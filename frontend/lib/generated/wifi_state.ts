// GENERATED FILE - DO NOT EDIT.
// Source: contracts/schema/wifi_state.schema.json
// Regenerate: python3 tools/gen_contracts.py

import { z } from "zod";

/** A board's Wi-Fi as it reports it on up/wifi when it connects, when its network changes, after each scan and after each Wi-Fi order from afar (KEHOACH 10.6): the network it holds with its details, the networks it remembers and last heard, and how the last order from afar ended. NO_SERVER: the network gave an address but no way to the broker, so the board went back to the one it had; REFUSED: forgetting the network in use. */
export interface WifiStatePayload {
  deviceId: string;
  joined: boolean;
  ssid?: string;
  ip?: string;
  rssiDbm?: number;
  info?: {
    netmask: string;
    gateway: string;
    dns?: string;
    channel: number;
    bssid: string;
    security: "OPEN" | "WEP" | "WPA" | "WPA2" | "WPA3" | "WPA2_WPA3" | "OTHER";
  };
  known: {
    ssid: string;
    secure: boolean;
  }[];
  networks: {
    ssid: string;
    rssiDbm: number;
    secure: boolean;
  }[];
  scanning: boolean;
  last?: {
    op: "JOIN" | "FORGET";
    ssid: string;
    result: "OK" | "WRONG_PASSWORD" | "NO_NETWORK" | "TIMEOUT" | "NO_SERVER" | "REFUSED" | "BUSY";
  };
}

export const wifiStateSchema = z.strictObject({
  deviceId: z.string().max(32).regex(new RegExp("^[A-Za-z0-9_-]{4,32}$", "u")),
  joined: z.boolean(),
  ssid: z.string().min(1).max(32).optional(),
  ip: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")).optional(),
  rssiDbm: z.number().int().min(-128).max(0).optional(),
  info: z.strictObject({
    netmask: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")),
    gateway: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")),
    dns: z.string().max(15).regex(new RegExp("^[0-9.]{7,15}$", "u")).optional(),
    channel: z.number().int().min(1).max(14),
    bssid: z.string().max(17).regex(new RegExp("^([0-9a-f]{2}:){5}[0-9a-f]{2}$", "u")),
    security: z.enum(["OPEN", "WEP", "WPA", "WPA2", "WPA3", "WPA2_WPA3", "OTHER"]),
  }).optional(),
  known: z.array(z.strictObject({
    ssid: z.string().min(1).max(32),
    secure: z.boolean(),
  })).max(5),
  networks: z.array(z.strictObject({
    ssid: z.string().min(1).max(32),
    rssiDbm: z.number().int().min(-128).max(0),
    secure: z.boolean(),
  })).max(16),
  scanning: z.boolean(),
  last: z.strictObject({
    op: z.enum(["JOIN", "FORGET"]),
    ssid: z.string().min(1).max(32),
    result: z.enum(["OK", "WRONG_PASSWORD", "NO_NETWORK", "TIMEOUT", "NO_SERVER", "REFUSED", "BUSY"]),
  }).optional(),
}) satisfies z.ZodType<WifiStatePayload>;
