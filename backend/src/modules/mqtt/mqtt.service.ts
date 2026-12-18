import { setTimeout as sleep } from "node:timers/promises";

import { Injectable, Logger, ServiceUnavailableException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import mqtt, { type IClientOptions, type IPublishPacket, type MqttClient } from "mqtt";

import { buildTopic, matchTopic, topicFilter, TOPICS, type Topic } from "../../common/generated/topics.js";
import type { Env } from "../../config/env.schema.js";
import { PrismaService } from "../../database/prisma.service.js";
import { ChunkError, ChunkJoiner, kept, parseChunk, type FileTopic, type Joined } from "./chunks.js";
import { BOARD_EVENT, type BoardFile, type BoardMessage, type BoardTopic } from "./mqtt.events.js";

const RECONNECT_MS = 5000;
const CONNECT_TIMEOUT_MS = 10_000;
const SESSION_EXPIRY_S = 7 * 24 * 3600;
const HANDLER_TRIES = 5;
const RETRY_FIRST_MS = 1000;
const RETRY_CEILING_MS = 30_000;
const BROKER_API_TIMEOUT_MS = 5000;
// Stands in for mqtt.js's own PUBACK, which settle() sends once the handler is done.
const DEFERRED = new Error("acknowledged after the handler");

type Acker = { _sendPacket(packet: { cmd: "puback"; messageId: number; reasonCode: number }): void };

/** The down topics the api sends on; each is checked against its contract before it leaves. */
export type DownTopic =
  | "commands"
  | "cmd"
  | "claim_offer"
  | "recorder_answer"
  | "speakers"
  | "ack"
  | "ota"
  | "sample_plan"
  | "sample_result"
  | "ticket"
  | "activities"
  | "enrol";

function isBoardTopic(id: string): id is BoardTopic {
  return id in BOARD_EVENT;
}

function isFileTopic(id: BoardTopic): id is FileTopic {
  return id === "image" || id === "note" || id === "file";
}

/** The bridge between the boards and the api: every up topic it handles, validated, onto the bus (KEHOACH 10.6). */
@Injectable()
export class MqttService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(MqttService.name);
  private readonly refusals = new Map<string, number>();
  private client?: MqttClient;
  // A packet id names a message only on the connection that carried it.
  private link = 0;
  private closing = false;
  private readonly lanes = new Map<string, Promise<void>>();
  private readonly chunks: ChunkJoiner;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly bus: EventEmitter2,
    private readonly db: PrismaService,
  ) {
    this.chunks = new ChunkJoiner(config.get("CAPTURE_FILE_MAX_BYTES", { infer: true }));
  }

  onModuleInit(): void {
    const url = this.config.get("MQTT_URL", { infer: true });
    if (!url) {
      this.log.warn("MQTT_URL unset: the bridge to the boards stays off");
      return;
    }
    const clientId = this.config.get("MQTT_CLIENT_ID", { infer: true });
    const options: IClientOptions = {
      username: this.config.get("MQTT_USERNAME", { infer: true }),
      password: this.config.get("MQTT_PASSWORD", { infer: true }),
      reconnectPeriod: RECONNECT_MS,
      connectTimeout: CONNECT_TIMEOUT_MS,
      protocolVersion: 5,
      ...(clientId
        ? { clientId, clean: false, properties: { sessionExpiryInterval: SESSION_EXPIRY_S } }
        : { clean: true }),
    };
    const client = mqtt.connect(url, options);
    this.client = client;
    // mqtt.js acks inside its read loop, where a handler awaiting its own PUBACK would wait forever.
    client.handleMessage = (packet, done) => {
      this.receive(client, packet, this.link);
      done(DEFERRED);
    };
    client.on("connect", () => {
      this.link += 1;
      this.subscribeUp(client).catch((error: Error) => this.log.error(`subscribe failed: ${error.message}`));
    });
    client.on("error", (error) => this.log.error(`broker: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await this.client?.endAsync();
  }

  get connected(): boolean {
    return this.client?.connected ?? false;
  }

  /** How many messages of a topic were refused as off their schema since the api started. */
  refused(topic: string): number {
    return this.refusals.get(topic) ?? 0;
  }

  /** Every topic with a refused message since the api started, the most refused first. */
  refusedAll(): { topic: string; count: number }[] {
    return [...this.refusals].map(([topic, count]) => ({ topic, count })).sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));
  }

  /** Validate one received message and hand it to the bus; what the client callback and the e2e suites both call.
   *  @return false when the message should stay with the broker to be delivered again */
  async ingest(path: string, raw: Buffer, retained: boolean, receivedAt = new Date(), link = this.link): Promise<boolean> {
    const match = matchTopic(path);
    if (!match || !isBoardTopic(match.topic.id)) {
      this.log.warn(`no handler for ${path}`);
      return true;
    }
    if (isFileTopic(match.topic.id)) {
      return this.ingestChunk(match.topic.id, match.deviceId, raw, retained, receivedAt, link);
    }
    const decoded = this.decode(match.topic, raw);
    if ("reason" in decoded) {
      this.log.warn(`${match.topic.id} from ${match.deviceId} refused: ${decoded.reason}`);
      this.refusals.set(match.topic.id, (this.refusals.get(match.topic.id) ?? 0) + 1);
      return true;
    }
    const message: BoardMessage = {
      topic: match.topic.id,
      deviceId: match.deviceId,
      payload: decoded.value,
      receivedAt,
      retained,
    };
    return this.deliver(message, match.topic, link);
  }

  /** Publish one message to a board on a down topic, with the topic's QoS and retain flag (KEHOACH 10.6).
   *  @throws ServiceUnavailableException BROKER_DOWN while the bridge is off or not connected */
  async send(id: DownTopic, deviceId: string, payload: unknown): Promise<void> {
    const topic = TOPICS[id];
    const checked = topic.schema.safeParse(payload);
    if (!checked.success) {
      throw new Error(`${id} for ${deviceId} is off its schema: ${checked.error.issues.map((one) => one.message).join("; ")}`);
    }
    await this.publish(topic, deviceId, JSON.stringify(checked.data));
  }

  /** Publish bytes to a board on its binary topic, a chunk whose header the caller wrote (KEHOACH 3.22).
   *  @throws ServiceUnavailableException BROKER_DOWN while the bridge is off or not connected */
  sendBytes(id: "clip", deviceId: string, bytes: Buffer): Promise<void> {
    return this.publish(TOPICS[id], deviceId, bytes);
  }

  /** Forget the logins the broker cached, then close this board's session, so a removed ticket stops now rather than at
   *  its next connect (KEHOACH 10.6).
   *  @return false when the broker api is unset or refuses; best effort, never throws */
  async closeSession(deviceId: string): Promise<boolean> {
    const base = this.config.get("EMQX_API_URL", { infer: true });
    const password = this.config.get("EMQX_API_PASSWORD", { infer: true });
    if (!base || !password) {
      this.log.warn(`no broker api, ${deviceId} keeps its session until it drops`);
      return false;
    }
    try {
      const login = await this.brokerApi(`${base}/login`, "POST", { username: this.config.get("EMQX_API_USERNAME", { infer: true }), password });
      const { token } = (await login.json()) as { token: string };
      await this.brokerApi(`${base}/authentication/node_cache/reset`, "POST", undefined, token);
      // 404: no session is open, which is the state wanted.
      await this.brokerApi(`${base}/clients/${encodeURIComponent(deviceId)}`, "DELETE", undefined, token, [404]);
      this.log.log(`${deviceId}: broker session closed`);
      return true;
    } catch (error) {
      this.log.warn(`${deviceId} keeps its broker session: ${(error as Error).message}`);
      return false;
    }
  }

  private async publish(topic: Topic, deviceId: string, body: string | Buffer): Promise<void> {
    if (!this.client?.connected) {
      throw new ServiceUnavailableException("BROKER_DOWN");
    }
    await this.client.publishAsync(buildTopic(topic.id, deviceId), body, { qos: topic.qos, retain: topic.retain });
  }

  private async brokerApi(url: string, method: "POST" | "DELETE", body?: object, token?: string, alsoFine: readonly number[] = []): Promise<Response> {
    const res = await fetch(url, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(BROKER_API_TIMEOUT_MS),
    });
    if (!res.ok && !alsoFine.includes(res.status)) {
      throw new Error(`${method} ${new URL(url).pathname} answered ${res.status}`);
    }
    return res;
  }

  // A chunk is acknowledged once it is held; the capture itself is acked on down/ack only when stored (KEHOACH 10.6).
  private async ingestChunk(topic: FileTopic, deviceId: string, raw: Buffer, retained: boolean, receivedAt: Date, link: number): Promise<boolean> {
    let joined: Joined;
    try {
      const { header, data } = parseChunk(raw);
      if (!kept(topic, header)) {
        return true;
      }
      joined = this.chunks.add(deviceId, topic, header, data);
    } catch (error) {
      if (error instanceof ChunkError) {
        this.log.warn(`${topic} from ${deviceId} refused: ${error.message}`);
        return true;
      }
      throw error;
    }
    if (!joined.file) {
      return true;
    }
    const { boot, seq, flags } = joined.header;
    const message: BoardMessage<BoardFile> = { topic, deviceId, payload: { boot, seq, flags, bytes: joined.file }, receivedAt, retained };
    const delivered = await this.deliver(message, TOPICS[topic], link);
    if (delivered) {
      this.chunks.forget(joined.key);
    }
    return delivered;
  }

  private async subscribeUp(client: MqttClient): Promise<void> {
    const ids = Object.keys(BOARD_EVENT) as BoardTopic[];
    for (const id of ids) {
      await client.subscribeAsync(topicFilter(id), { qos: TOPICS[id].qos });
    }
    this.log.log(`subscribed to ${ids.length} up topics as ${this.config.get("MQTT_USERNAME", { infer: true })}`);
  }

  // One board's messages are handled in the order they arrived; boards do not wait on each other.
  private receive(client: MqttClient, packet: IPublishPacket, link: number): void {
    const deviceId = matchTopic(packet.topic)?.deviceId ?? packet.topic;
    const tail = (this.lanes.get(deviceId) ?? Promise.resolve()).then(async () => {
      try {
        if (await this.ingest(packet.topic, Buffer.from(packet.payload), packet.retain, new Date(), link)) {
          this.settle(client, packet, link);
        }
      } catch (error) {
        this.log.error(`${packet.topic} not handled: ${(error as Error).message}`);
      }
    });
    this.lanes.set(deviceId, tail);
    void tail.finally(() => {
      if (this.lanes.get(deviceId) === tail) {
        this.lanes.delete(deviceId);
      }
    });
  }

  private async deliver(message: BoardMessage, topic: Topic, link: number): Promise<boolean> {
    let failed = 0;
    for (let waitMs = RETRY_FIRST_MS; ; waitMs = Math.min(waitMs * 2, RETRY_CEILING_MS)) {
      try {
        await this.bus.emitAsync(BOARD_EVENT[message.topic], message);
        return true;
      } catch (error) {
        const why = (error as Error).message;
        if (topic.qos === 0) {
          this.log.error(`${message.topic} from ${message.deviceId} not handled: ${why}`);
          return true;
        }
        if (this.closing || link !== this.link || (this.client !== undefined && !this.client.connected)) {
          this.log.warn(`${message.topic} from ${message.deviceId} left to the broker to deliver again: ${why}`);
          return false;
        }
        // Only a failure while the database answers counts against the message itself.
        failed += (await this.databaseAnswers()) ? 1 : 0;
        if (failed >= HANDLER_TRIES) {
          this.log.error(`${message.topic} from ${message.deviceId} dropped after ${failed} tries: ${why}`);
          return true;
        }
        this.log.warn(`${message.topic} from ${message.deviceId} failed, again in ${waitMs} ms: ${why}`);
        await sleep(waitMs, undefined, { ref: false });
      }
    }
  }

  private settle(client: MqttClient, packet: IPublishPacket, link: number): void {
    if (packet.qos !== 1 || packet.messageId === undefined || link !== this.link || !client.connected) {
      return;
    }
    (client as unknown as Acker)._sendPacket({ cmd: "puback", messageId: packet.messageId, reasonCode: 0 });
  }

  private async databaseAnswers(): Promise<boolean> {
    try {
      await this.db.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }

  private decode(topic: Topic, raw: Buffer): { value: unknown } | { reason: string } {
    const text = raw.toString("utf8");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return { reason: `not json (${text.slice(0, 40)})` };
    }
    const result = topic.schema?.safeParse(body);
    if (!result) {
      return { reason: "a binary topic has no json handler" };
    }
    if (result.success) {
      return { value: result.data };
    }
    return {
      reason: result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`).join("; "),
    };
  }
}
