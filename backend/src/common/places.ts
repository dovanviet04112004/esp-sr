import { PROVINCES, type Province, type Ward } from "./generated/places.js";

const PROVINCE = new Map(PROVINCES.map((province) => [province.code, province]));
const WARD = new Map<string, { ward: Ward; province: Province }>(
  PROVINCES.flatMap((province) => province.wards.map((ward) => [ward.code, { ward, province }] as const)),
);

/** An address as it is kept: two catalogue codes and one free line (KEHOACH 10.5). */
export interface AddressCodes {
  provinceCode: string | null;
  wardCode: string | null;
  addressLine: string | null;
}

/** The fields that keep an address from standing: a province and a ward of it, whenever any part is given. */
export function addressGaps({ provinceCode, wardCode, addressLine }: AddressCodes): string[] {
  if (!provinceCode && !wardCode && !addressLine) {
    return [];
  }
  const gaps = provinceCode && PROVINCE.has(provinceCode) ? [] : ["provinceCode"];
  return wardCode && provinceCode && WARD.get(wardCode)?.province.code === provinceCode ? gaps : [...gaps, "wardCode"];
}

/** The address as people write it, line first, named from the codes; null when there is none. */
export function addressOf({ wardCode, addressLine }: AddressCodes): string | null {
  const hit = wardCode ? WARD.get(wardCode) : undefined;
  return hit ? [addressLine, hit.ward.name, hit.province.name].filter(Boolean).join(", ") : null;
}
