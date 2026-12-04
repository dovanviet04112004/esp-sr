"use client";

import { Banner, Input, LayerDialog, Select } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMessages, useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import { useGroups } from "@/components/devices/group-dialogs";
import { shownInline, useNotify } from "@/components/ui/notify";
import { api } from "@/lib/api";
import type { Role } from "@/lib/nav";
import { useFault } from "@/lib/fault";
import type { DeviceRow, Page } from "@/lib/socket";
import {
  BOARDLESS,
  PARAM_START,
  RULE_ACTIONS,
  RULE_KEYS,
  RULE_TRIGGERS,
  useTriggerLine,
  type RuleAction,
  type RuleDetail,
  type RuleParams,
  type RuleRow,
  type RuleScope,
  type RuleTrigger,
} from "./shared";

const kDevicesTake = 200;
const PERCENT = 100;
const COOLDOWN_START_MIN = 60;

/** One number field of a trigger's parameters; an empty field holds NaN, which the api refuses as PARAMS_INVALID. */
function NumberField({
  label,
  value,
  onChange,
  step,
}: {
  label: string;
  value: number | string | undefined;
  onChange: (next: number) => void;
  step?: string;
}) {
  return (
    <Input
      label={label}
      inputMode="decimal"
      type="number"
      step={step ?? "any"}
      value={value === undefined || Number.isNaN(value) ? "" : String(value)}
      onChange={(event) => onChange(event.target.value === "" ? Number.NaN : Number(event.target.value))}
    />
  );
}

/** The fields of one trigger's parameters (KEHOACH 10.11). */
function ParamFields({ trigger, params, onChange }: { trigger: RuleTrigger; params: RuleParams; onChange: (next: RuleParams) => void }) {
  const t = useTranslations("rules");
  const classes = (useMessages() as { detectClasses: Record<string, string> }).detectClasses;
  const set = (key: string, value: number | string) => onChange({ ...params, [key]: value });
  switch (trigger) {
    case "DEVICE_OFFLINE":
      return <NumberField label={t("p_minutes")} value={params.minutes} onChange={(next) => set("minutes", next)} step="1" />;
    case "DROPS_ABOVE":
      return <NumberField label={t("p_count")} value={params.count} onChange={(next) => set("count", next)} step="1" />;
    case "RAM_LOW":
      return <NumberField label={t("p_kib")} value={params.kib} onChange={(next) => set("kib", next)} step="1" />;
    case "RSSI_WEAK":
      return <NumberField label={t("p_dbm")} value={params.dbm} onChange={(next) => set("dbm", next)} step="1" />;
    case "CAPTURE_STUCK":
      return <NumberField label={t("p_stuckHours")} value={params.hours} onChange={(next) => set("hours", next)} step="1" />;
    case "TEMP_ABOVE":
      return <NumberField label={t("p_celsius")} value={params.celsius} onChange={(next) => set("celsius", next)} />;
    case "ADC_ABOVE":
      return (
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Select
            label={t("p_channel")}
            value={String(params.channel ?? 0)}
            onValueChange={(next) => set("channel", Number(next))}
            items={Object.fromEntries([0, 1, 2, 3].map((one) => [String(one), t("channelOf", { channel: one })]))}
            className="w-full"
          />
          <NumberField label={t("p_mv")} value={params.mv} onChange={(next) => set("mv", next)} step="1" />
        </div>
      );
    case "IR_ACTIVE":
      return (
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Input label={t("p_from")} type="time" value={String(params.from ?? "")} onChange={(event) => set("from", event.target.value)} />
          <Input label={t("p_to")} type="time" value={String(params.to ?? "")} onChange={(event) => set("to", event.target.value)} />
        </div>
      );
    case "GEOFENCE_EXIT":
      return (
        <div className="grid items-start gap-4 sm:grid-cols-3">
          <NumberField label={t("p_lat")} value={params.lat} onChange={(next) => set("lat", next)} />
          <NumberField label={t("p_lon")} value={params.lon} onChange={(next) => set("lon", next)} />
          <NumberField label={t("p_radiusM")} value={params.radiusM} onChange={(next) => set("radiusM", next)} step="1" />
        </div>
      );
    case "DETECTION":
      return (
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Select
            label={t("p_className")}
            value={String(params.className ?? "person")}
            onValueChange={(next) => set("className", String(next))}
            items={Object.fromEntries(Object.entries(classes).sort((a, b) => a[1].localeCompare(b[1])))}
            className="w-full"
          />
          <NumberField
            label={t("p_minScore")}
            value={typeof params.minScore === "number" ? Math.round(params.minScore * PERCENT) : undefined}
            onChange={(next) => set("minScore", next / PERCENT)}
            step="1"
          />
        </div>
      );
    case "SAMPLES_WAITING":
      return <NumberField label={t("p_hours")} value={params.hours} onChange={(next) => set("hours", next)} step="1" />;
    case "DAILY_SILENT":
      return <NumberField label={t("p_hour")} value={params.hour} onChange={(next) => set("hour", next)} step="1" />;
    default:
      return <p className="m-0 text-sm text-kumo-subtle">{t("noParams")}</p>;
  }
}

/** Add a rule, or change one: a rule's trigger and scope stay as set, a new trigger is a new rule (KEHOACH 10.11). */
export function RuleDialog({ role, rule, onClose }: { role: Role; rule?: RuleRow; onClose: () => void }) {
  const t = useTranslations("rules");
  const common = useTranslations("common");
  const cache = useQueryClient();
  const notify = useNotify();
  const faultOf = useFault();
  const triggerLine = useTriggerLine();
  const staff = role !== "USER";
  const [name, setName] = useState(rule?.name ?? "");
  const [trigger, setTrigger] = useState<RuleTrigger>(rule?.trigger ?? "DEVICE_OFFLINE");
  const [params, setParams] = useState<RuleParams>(rule?.params ?? PARAM_START.DEVICE_OFFLINE);
  const [scope, setScope] = useState<RuleScope>(rule?.scope ?? "DEVICE");
  const [deviceId, setDeviceId] = useState(rule?.deviceId ?? "");
  const [ownerId, setOwnerId] = useState(rule?.owner?.id ?? "");
  const [groupId, setGroupId] = useState(rule?.group?.id ?? "");
  const groups = useGroups(staff && !rule);
  const [action, setAction] = useState<RuleAction>(rule?.action ?? "NOTIFY");
  const [cooldown, setCooldown] = useState(String(rule?.cooldownMin ?? COOLDOWN_START_MIN));
  const boardless = BOARDLESS.includes(trigger);
  const devices = useQuery({
    queryKey: ["devices", "rule-pick"],
    queryFn: async () => (await api<Page<DeviceRow>>(`/devices?take=${kDevicesTake}`)).rows.filter((one) => one.status === "ACTIVE"),
    enabled: !rule,
  });
  const owners = useMemo(() => {
    const seen = new Map<string, string>();
    for (const one of devices.data ?? []) {
      if (one.owner) {
        seen.set(one.owner.id, one.owner.name);
      }
    }
    return Object.fromEntries([...seen].sort((a, b) => a[1].localeCompare(b[1])));
  }, [devices.data]);
  const scopes: RuleScope[] = boardless ? ["ALL"] : staff ? ["DEVICE", "GROUP", "OWNER", "ALL"] : ["DEVICE", "OWNER"];
  const shownScope = scopes.includes(scope) ? scope : scopes[0];
  const actions = RULE_ACTIONS.filter((one) => one !== "CAPTURE" || (role === "ADMIN" && !boardless));
  const save = useMutation({
    mutationFn: () => {
      const cooldownMin = Number(cooldown);
      if (rule) {
        return api<RuleDetail>(`/rules/${rule.id}`, { method: "PATCH", json: { name: name.trim(), params, action, cooldownMin } });
      }
      return api<RuleDetail>("/rules", {
        method: "POST",
        json: {
          name: name.trim(),
          trigger,
          params,
          scope: shownScope,
          ...(shownScope === "DEVICE" ? { deviceId } : {}),
          ...(shownScope === "OWNER" && staff ? { ownerId } : {}),
          ...(shownScope === "GROUP" ? { groupId } : {}),
          action,
          cooldownMin,
        },
      });
    },
    onSuccess: (saved) => {
      void cache.invalidateQueries({ queryKey: RULE_KEYS.all });
      notify.done(rule ? t("saved", { name: saved.name }) : t("added", { name: saved.name }));
      onClose();
    },
    onError: shownInline,
  });
  const ready =
    name.trim() !== "" &&
    /^\d+$/.test(cooldown) &&
    Number(cooldown) >= 1 &&
    (rule !== undefined || shownScope !== "DEVICE" || deviceId !== "") &&
    (rule !== undefined || shownScope !== "OWNER" || !staff || ownerId !== "") &&
    (rule !== undefined || shownScope !== "GROUP" || groupId !== "");
  return (
    <LayerDialog.Root open onOpenChange={(open) => (open ? null : onClose())} dismissDisabled={save.isPending}>
      <LayerDialog.Content size="lg" closeLabel={common("close")}>
        <LayerDialog.Title>{rule ? t("editTitle") : t("addTitle")}</LayerDialog.Title>
        <LayerDialog.Description>{rule ? triggerLine(rule.trigger, rule.params) : t("addLead")}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex flex-col gap-4">
            <Input label={t("name")} value={name} onChange={(event) => setName(event.target.value)} />
            {rule ? null : (
              <Select
                label={t("trigger")}
                value={trigger}
                onValueChange={(next) => {
                  const picked = next as RuleTrigger;
                  setTrigger(picked);
                  setParams(PARAM_START[picked]);
                }}
                items={Object.fromEntries(RULE_TRIGGERS.filter((one) => staff || !BOARDLESS.includes(one)).map((one) => [one, t(`trigger_${one}`)]))}
                className="w-full"
              />
            )}
            <ParamFields trigger={trigger} params={params} onChange={setParams} />
            {rule ? null : (
              <div className="grid items-start gap-4 sm:grid-cols-2">
                <Select
                  label={t("scope")}
                  value={shownScope}
                  onValueChange={(next) => setScope(next as RuleScope)}
                  items={Object.fromEntries(scopes.map((one) => [one, t(staff ? `scope_${one}` : `scopeMine_${one}`)]))}
                  className="w-full"
                />
                {shownScope === "DEVICE" ? (
                  <Select
                    label={t("device")}
                    value={deviceId}
                    placeholder={t("devicePick")}
                    onValueChange={(next) => setDeviceId(String(next ?? ""))}
                    items={Object.fromEntries(
                      (devices.data ?? []).map((one) => [one.deviceId, one.name ? `${one.name} · ${one.deviceId}` : one.deviceId]),
                    )}
                    className="w-full"
                  />
                ) : shownScope === "GROUP" ? (
                  <Select
                    label={t("group")}
                    value={groupId}
                    placeholder={t("groupPick")}
                    onValueChange={(next) => setGroupId(String(next ?? ""))}
                    items={Object.fromEntries((groups.data ?? []).map((one) => [one.id, one.name]))}
                    className="w-full"
                  />
                ) : shownScope === "OWNER" && staff ? (
                  <Select
                    label={t("owner")}
                    value={ownerId}
                    placeholder={t("ownerPick")}
                    onValueChange={(next) => setOwnerId(String(next ?? ""))}
                    items={owners}
                    className="w-full"
                  />
                ) : null}
              </div>
            )}
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <Select
                label={t("action")}
                value={action}
                onValueChange={(next) => setAction(next as RuleAction)}
                items={Object.fromEntries(actions.map((one) => [one, t(`action_${one}`)]))}
                className="w-full"
              />
              <Input
                label={t("cooldown")}
                inputMode="numeric"
                description={t("cooldownHint")}
                value={cooldown}
                onChange={(event) => setCooldown(event.target.value.replace(/\D/g, "").slice(0, 5))}
              />
            </div>
            {save.isError ? <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={faultOf(save.error)} /> : null}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel={common("cancel")}>
          <LayerDialog.Actions.Primary loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            {rule ? t("save") : t("add")}
          </LayerDialog.Actions.Primary>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
