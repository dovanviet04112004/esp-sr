// Spellings one accent says as another onset, after lang_vi.yaml; `qu` keeps its own, for the glide it carries.
const ACCENTS: readonly Readonly<Record<string, string>>[] = [
  { tr: "ch", s: "x", gi: "d", r: "d", gh: "g", ngh: "ng", c: "k" },
  { v: "d", gi: "d", gh: "g", ngh: "ng", c: "k" },
];
const ONSET = /^(?:ngh|ng|nh|gh|gi(?=[aăâeêioôơuưy])|kh|ph|th|tr|ch|qu|[bcdđghklmnprstvx])/u;
const TONE = /[̣̀́̃̉]/u;
const TILDE = "̃";
const HOOK = "̉";
const APART_MAX = 1;

interface Syllable {
  onsets: string[];
  rhyme: string;
  tone: string;
}

function syllablesOf(phrase: string): Syllable[] {
  return phrase
    .toLowerCase()
    .split(/[^\p{L}\p{M}]+/u)
    .filter(Boolean)
    .map((word) => {
      const spelled = word.normalize("NFD");
      const tone = spelled.match(TONE)?.[0] ?? "";
      const letters = spelled.replace(TONE, "").normalize("NFC");
      const onset = letters.match(ONSET)?.[0] ?? "";
      const rhyme = letters.slice(onset.length);
      return { onsets: ACCENTS.map((said) => said[onset] ?? onset), rhyme: rhyme === "y" ? "i" : rhyme, tone: tone === TILDE ? HOOK : tone };
    });
}

/** Whether a board may take one phrase for the other: as many syllables, and at most one onset, rhyme or tone apart in
 *  a northern or a southern voice (KEHOACH 10.17). */
export function soundsLike(one: string, other: string): boolean {
  const a = syllablesOf(one);
  const b = syllablesOf(other);
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return ACCENTS.some((_, accent) => {
    const apart = a.reduce((sum, x, at) => {
      const y = b[at];
      return sum + Number(x.onsets[accent] !== y.onsets[accent]) + Number(x.rhyme !== y.rhyme) + Number(x.tone !== y.tone);
    }, 0);
    return apart <= APART_MAX;
  });
}
