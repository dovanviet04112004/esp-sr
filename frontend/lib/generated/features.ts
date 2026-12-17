// GENERATED FILE - DO NOT EDIT.
// Source: contracts/features.yaml
// Regenerate: python3 tools/gen_contracts.py

/** What a board can do, in the contract's order (KEHOACH 10.6). */
export const FEATURES = ["voice", "camera", "sensors", "speaker", "board_page", "samples", "ota", "activities"] as const;

export type Feature = (typeof FEATURES)[number];

/** The keys of a board whose firmware predates the list, by the board kind it reports. */
export const LEGACY_FEATURES: Readonly<Record<string, readonly Feature[]>> = {
  B: ["voice", "ota"],
  C: ["voice", "camera", "sensors", "speaker", "board_page", "samples", "ota"],
};

export function isFeature(key: string): key is Feature {
  return (FEATURES as readonly string[]).includes(key);
}
