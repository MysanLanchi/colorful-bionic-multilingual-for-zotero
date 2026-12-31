/**
 * Phase 4B — Authoritative German Linguistic-to-Visual Category Mapping
 *
 * Implements the Phase 4A-approved Visual Category Mapping Specification strictly
 * separating linguistic POS annotations from the 6 frozen visual highlight categories
 * (`noun`, `verb`, `conjunction`, `adjective`, `adverb`, `punctuation`) + `other`.
 *
 * Zero Node.js dependencies (safe for Zotero 10 Gecko 140 & Node.js).
 */
import type { VisualPosCategory } from "../types";

export const FROZEN_VISUAL_CATEGORIES: readonly VisualPosCategory[] = [
  "noun",
  "verb",
  "conjunction",
  "adjective",
  "adverb",
  "punctuation",
  "other",
] as const;

/** Exact parity with English production `PUNCT_HIGHLIGHT` in `src/utils/nlp.ts`. */
export const GERMAN_PUNCT_HIGHLIGHT = new Set<string>([
  ",",
  ";",
  ".",
  "?",
  "!",
  "，",
  "；",
  "。",
  "？",
  "！",
]);

/**
 * Closed list of German conjunctive adverbs / discourse connectives used ONLY when
 * the explicit optional visual toggle `discourseConnectivesAsConjunction` is enabled.
 * Primary linguistic-faithful mapping keeps all of these as `"adverb"`.
 */
export const GERMAN_DISCOURSE_CONNECTIVE_ADVERBS = new Set<string>([
  "jedoch",
  "dennoch",
  "folglich",
  "hingegen",
  "allerdings",
  "deshalb",
  "deswegen",
  "infolgedessen",
  "einerseits",
  "andererseits",
  "trotzdem",
  "gleichwohl",
  "ferner",
  "zudem",
  "außerdem",
  "überdies",
  "indessen",
  "demnach",
  "somit",
  "mithin",
]);

export interface GermanVisualMappingOptions {
  discourseConnectivesAsConjunction?: boolean;
}

/**
 * Map an 18-tag augmented German UD+`PTKVZ` linguistic tag to the frozen visual category.
 *
 * Key rules:
 * - `PTKVZ` (confirmed separable verb particle) -> `"verb"` (Product Decision §2.1 / Phase 4B §3).
 * - `VERB`, `AUX` (incl. modals & auxiliaries) -> `"verb"`.
 * - `NOUN`, `PROPN` (incl. Komposita, Nominalisierung, hyphenated compounds) -> `"noun"`.
 * - `CCONJ`, `SCONJ` -> `"conjunction"`.
 * - `ADJ` (incl. attributive & predicative participles) -> `"adjective"`.
 * - `ADV` (excl. `PTKVZ`) -> `"adverb"` (or `"conjunction"` if optional discourse toggle is on).
 * - `PUNCT` in `GERMAN_PUNCT_HIGHLIGHT` -> `"punctuation"`, else `"other"`.
 * - All other tags (`DET`, non-`PTKVZ` `ADP`, `PRON`/`PRF`, `NUM`, `PART` [`nicht`/`zu`], `INTJ`, `SYM`, `X`) -> `"other"`.
 */
export function mapGermanTagToVisual(
  surfaceForm: string,
  linguisticTag: string,
  options: GermanVisualMappingOptions = {},
): VisualPosCategory {
  if (linguisticTag === "PTKVZ") return "verb";
  if (linguisticTag === "VERB" || linguisticTag === "AUX") return "verb";
  if (linguisticTag === "NOUN" || linguisticTag === "PROPN") return "noun";
  if (linguisticTag === "CCONJ" || linguisticTag === "SCONJ") return "conjunction";
  if (linguisticTag === "ADJ") return "adjective";
  if (linguisticTag === "ADV") {
    if (
      options.discourseConnectivesAsConjunction &&
      GERMAN_DISCOURSE_CONNECTIVE_ADVERBS.has(surfaceForm.toLowerCase())
    ) {
      return "conjunction";
    }
    return "adverb";
  }
  if (linguisticTag === "PUNCT") {
    return GERMAN_PUNCT_HIGHLIGHT.has(surfaceForm) ? "punctuation" : "other";
  }
  return "other";
}
