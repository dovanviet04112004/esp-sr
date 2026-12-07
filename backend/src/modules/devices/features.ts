import type { Prisma } from "@prisma/client";

import { FEATURES, isFeature, LEGACY_FEATURES, type Feature } from "../../common/generated/features.js";

/** What a board can do (KEHOACH 10.6): the keys it reports, or those of its kind when its firmware predates the list. */
export function featuresOf(device: { features: readonly string[]; board: string | null }): Feature[] {
  const reported = device.features.filter(isFeature);
  if (reported.length > 0) {
    return reported;
  }
  return [...((device.board ? LEGACY_FEATURES[device.board] : undefined) ?? [])];
}

/** The boards that can do key, read in SQL the way featuresOf reads one row. */
export function withFeature(key: Feature): Prisma.DeviceWhereInput {
  const kinds = Object.entries(LEGACY_FEATURES)
    .filter(([, keys]) => keys.includes(key))
    .map(([kind]) => kind);
  return { OR: [{ features: { has: key } }, { features: { isEmpty: true }, board: { in: kinds } }] };
}

/** Every key a set of boards can do between them, in the contract's order. */
export function unionOf(devices: readonly { features: readonly string[]; board: string | null }[]): Feature[] {
  const held = new Set(devices.flatMap(featuresOf));
  return FEATURES.filter((key) => held.has(key));
}
