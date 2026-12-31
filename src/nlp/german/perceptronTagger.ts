/**
 * Phase 4B — Pure TypeScript German Averaged Perceptron POS + PTKVZ Tagger
 *
 * Inference-only optional developer module for `colorful-bionic-de-perceptron-v1`
 * JSON models (NOT bundled with any weights in public releases; public builds use
 * the MIT-licensed `de-compromise` adapter by default).
 *
 * Zero Node.js dependencies (safe for Zotero 10 Gecko 140 SpiderMonkey & Node.js).
 *
 * Strategies:
 *   - Strategy A (`"A"`): Pure contextual 18-tag UPOS + `PTKVZ` perceptron inference.
 *   - Strategy B (`"B"`, default): Strategy A + general German clause-context separable-verb
 *     refinement (handles Hauptsatz, Nebensatz, Perfekt, zu-Infinitiv, Modalverb, multiple
 *     clauses/verbs, long-distance particles, NP-preposition blocking, idiom blocking, and
 *     copular predicate guard).
 */
import type { LinguisticTokenResult, PositionFreeTokenLabel } from "../types";
import { tokenizeGermanSurface } from "./tokenizer";
import { mapGermanTagToVisual } from "./visualMapping";

export type GermanTaggingStrategy = "A" | "B";

export const GERMAN_TAGSET_18: readonly string[] = [
  "NOUN",
  "PROPN",
  "VERB",
  "AUX",
  "PTKVZ",
  "ADJ",
  "ADV",
  "CCONJ",
  "SCONJ",
  "ADP",
  "DET",
  "PRON",
  "NUM",
  "PART",
  "PUNCT",
  "INTJ",
  "SYM",
  "X",
] as const;

export interface GermanPerceptronModelData {
  schema: string;
  quantized: boolean;
  quantScale: number;
  tags: string[];
  tagDict: Record<string, string>;
  weights: Record<string, number[]>;
  stats?: Record<string, unknown>;
}

/** Closed inventory of standard German separable verb particles (general German grammar). */
export const SEPARABLE_PARTICLE_CANDIDATES = new Set<string>([
  "ab", "an", "auf", "aus", "bei", "dar", "durch", "ein", "empor", "entgegen",
  "entlang", "fehl", "fern", "fest", "fort", "frei", "gegenüber", "heim",
  "her", "herab", "heran", "herauf", "heraus", "herbei", "herein", "herüber",
  "herum", "herunter", "hervor", "hin", "hinab", "hinauf", "hinaus", "hinein",
  "hinüber", "hinunter", "hinweg", "hinzu", "hoch", "klar", "kurz", "lahm",
  "los", "mit", "nach", "nieder", "offen", "preis", "rück", "sicher", "stand",
  "statt", "teil", "über", "um", "unter", "vor", "voran", "voraus", "vorbei",
  "vorher", "vorüber", "vorweg", "weg", "weiter", "wider", "wieder", "zu",
  "zurecht", "zurück", "zusammen", "zuvor", "zwischen",
]);

/** High-precision subset unambiguously functioning as PTKVZ when clause-final after a finite verb. */
const CLAUSE_FINAL_STRONG_PTKVZ = new Set<string>([
  "ab", "an", "auf", "aus", "bei", "dar", "durch", "ein", "empor", "entgegen",
  "fort", "herab", "heran", "herauf", "heraus", "herbei", "herein", "hervor",
  "hin", "hinab", "hinauf", "hinaus", "hinein", "hinzu", "los", "mit", "nach",
  "nieder", "preis", "statt", "teil", "um", "vor", "voran", "voraus", "vorbei",
  "weg", "weiter", "zu", "zurecht", "zurück", "zusammen",
]);

/** Copular verbs after which adjectival stems like `fest`, `offen`, `klar` are predicative ADJ, not PTKVZ. */
const COPULAR_LINKING_VERBS = new Set<string>([
  "sein", "bin", "bist", "ist", "sind", "seid", "war", "warst", "waren", "wart", "sei", "seien", "wäre", "wären",
  "bleiben", "bleibe", "bleibst", "bleibt", "blieb", "blieben",
  "werden", "werde", "wirst", "wird", "werdet", "wurde", "wurden", "würde", "würden",
  "wirken", "wirke", "wirkst", "wirkt", "wirkte", "wirkten",
  "scheinen", "scheine", "scheinst", "scheint", "schien", "schienen",
]);

const COPULAR_PREDICATE_ADJECTIVES = new Set<string>([
  "fest", "offen", "klar", "frei", "fern", "hoch", "kurz", "sicher", "los",
]);

const CLAUSE_BOUNDARY_PUNCT = new Set<string>([
  ".", ",", ";", ":", "!", "?", "–", "—", ")", "]", "''", "``", "…", "...", "--",
]);

const SINGLE_OR_MULTI_PUNCT_RE = /^(?:[.,;:?!()[\]{}"'„“‚‘«»–—/]|''|``|\.{2,}|-{2,})$/;
const PURE_NUM_OR_DATE_RE = /^(?:\d{1,2}\.\d{1,2}\.\d{2,4}|\d+(?:[.,]\d+)*\.?%?)$/;
const URL_RE = /^(?:https?:\/\/|www\.)/i;
const PUNCT_ONLY_UNICODE_RE = new RegExp("^[^\\p{L}\\p{N}]+$", "u");

/**
 * Validate a deserialized model object before constructing `GermanPerceptronTagger`.
 * Fails fast on corrupt, truncated, or schema-incompatible payloads.
 */
export function validateGermanPerceptronModel(
  raw: unknown,
): asserts raw is GermanPerceptronModelData {
  if (!raw || typeof raw !== "object") {
    throw new Error("German perceptron model payload must be a non-null object");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schema !== "string" || !obj.schema.startsWith("colorful-bionic-de-perceptron")) {
    throw new Error(`Unsupported German perceptron model schema: ${String(obj.schema)}`);
  }
  if (!Array.isArray(obj.tags) || obj.tags.length === 0 || !obj.tags.every((t) => typeof t === "string")) {
    throw new Error("German perceptron model missing valid tags array");
  }
  if (typeof obj.quantized !== "boolean") {
    throw new Error("German perceptron model missing boolean quantized flag");
  }
  if (!obj.weights || typeof obj.weights !== "object" || Array.isArray(obj.weights)) {
    throw new Error("German perceptron model missing weights map");
  }
  if (!obj.tagDict || typeof obj.tagDict !== "object" || Array.isArray(obj.tagDict)) {
    throw new Error("German perceptron model missing tagDict map");
  }
}

function wordShape(w: string): string {
  if (/^\d+([.,]\d+)*$/.test(w)) return "NUM";
  if (PUNCT_ONLY_UNICODE_RE.test(w)) return "PUNCT";
  let s = "";
  const lim = Math.min(w.length, 6);
  for (let i = 0; i < lim; i++) {
    const ch = w[i];
    if (/[A-ZÄÖÜ]/.test(ch)) s += "X";
    else if (/[a-zäöüß]/.test(ch)) s += "x";
    else if (/\d/.test(ch)) s += "d";
    else s += ch;
  }
  return s;
}

/**
 * Feature extractor compatible with the `colorful-bionic-de-perceptron-v1` schema.
 * DO NOT alter feature key formats without authorized model retraining.
 */
export function extractGermanFeatures(
  tokens: readonly string[],
  i: number,
  prevTag: string,
  prev2Tag: string,
): string[] {
  const w = tokens[i];
  const low = w.toLowerCase();
  const len = low.length;
  const isCap = /^[A-ZÄÖÜ]/.test(w);
  const isStart = i === 0;
  const prevW = i > 0 ? tokens[i - 1] : "<BOS>";
  const prevLow = prevW.toLowerCase();
  const prev2Low = i > 1 ? tokens[i - 2].toLowerCase() : "<BOS2>";
  const nextW = i + 1 < tokens.length ? tokens[i + 1] : "<EOS>";
  const nextLow = nextW.toLowerCase();
  const next2Low = i + 2 < tokens.length ? tokens[i + 2].toLowerCase() : "<EOS2>";
  const isClauseEnd = nextW === "<EOS>" || CLAUSE_BOUNDARY_PUNCT.has(nextW);

  const feats: string[] = [
    "b",
    `w=${low}`,
    `c=${isCap ? (isStart ? "S1" : "M1") : "0"}`,
    `sh=${wordShape(w)}`,
    `t1=${prevTag}`,
    `t2=${prev2Tag}`,
    `t12=${prev2Tag}_${prevTag}`,
    `w_t1=${low}_${prevTag}`,
    `pw=${prevLow}`,
    `p2w=${prev2Low}`,
    `nw=${nextLow}`,
    `n2w=${next2Low}`,
    `pw_w=${prevLow}_${low}`,
    `w_nw=${low}_${nextLow}`,
    `nc=${/^[A-ZÄÖÜ]/.test(nextW) ? "1" : "0"}`,
    `pc=${/^[A-ZÄÖÜ]/.test(prevW) ? "1" : "0"}`,
  ];

  if (len >= 2) {
    feats.push(`s2=${low.slice(-2)}`);
    feats.push(`p2=${low.slice(0, 2)}`);
  }
  if (len >= 3) {
    feats.push(`s3=${low.slice(-3)}`);
    feats.push(`p3=${low.slice(0, 3)}`);
  }
  if (len >= 4) {
    feats.push(`s4=${low.slice(-4)}`);
  }
  if (len >= 5) {
    feats.push(`s5=${low.slice(-5)}`);
  }
  if (w.includes("-")) feats.push("hyph=1");
  if (/[äöüßÄÖÜ]/.test(w)) feats.push("uml=1");
  if (len >= 12 && isCap) feats.push("longcap=1");
  if (SEPARABLE_PARTICLE_CANDIDATES.has(low)) {
    feats.push("sep_cand=1");
    feats.push(`sep_end=${isClauseEnd ? "1" : "0"}`);
    feats.push(`sep_nw=${nextLow}`);
    feats.push(`sep_t1=${prevTag}`);
  }
  return feats;
}

export interface GermanClassifyOptions {
  strategy?: GermanTaggingStrategy;
  discourseConnectivesAsConjunction?: boolean;
}

export class GermanPerceptronTagger {
  readonly tags: readonly string[];
  readonly schema: string;
  private readonly weights: Record<string, number[]>;
  private readonly isQuantized: boolean;
  private readonly tagDict: Record<string, string>;

  constructor(model: GermanPerceptronModelData) {
    validateGermanPerceptronModel(model);
    this.schema = model.schema;
    this.tags = [...model.tags];
    this.weights = model.weights;
    this.isQuantized = model.quantized;
    this.tagDict = model.tagDict;
  }

  /**
   * Predict 18-tag UPOS + `PTKVZ` sequence (Strategy A: pure contextual POS tagging).
   */
  predictTags(tokens: readonly string[]): string[] {
    const n = tokens.length;
    const out = new Array<string>(n);
    const numTags = this.tags.length;
    const scores = new Float64Array(numTags);
    const wMap = this.weights;
    const quantized = this.isQuantized;

    let prev2 = "<BOS2>";
    let prev1 = "<BOS>";

    for (let i = 0; i < n; i++) {
      const tok = tokens[i];

      if (SINGLE_OR_MULTI_PUNCT_RE.test(tok)) {
        out[i] = "PUNCT";
        prev2 = prev1;
        prev1 = "PUNCT";
        continue;
      }
      if (URL_RE.test(tok)) {
        out[i] = "X";
        prev2 = prev1;
        prev1 = "X";
        continue;
      }
      if (PURE_NUM_OR_DATE_RE.test(tok)) {
        out[i] = "NUM";
        prev2 = prev1;
        prev1 = "NUM";
        continue;
      }

      const shortcut = i > 0 ? this.tagDict[tok] : undefined;
      if (shortcut) {
        out[i] = shortcut;
        prev2 = prev1;
        prev1 = shortcut;
        continue;
      }

      scores.fill(0);
      const feats = extractGermanFeatures(tokens, i, prev1, prev2);
      for (let f = 0; f < feats.length; f++) {
        const entry = wMap[feats[f]];
        if (!entry) continue;
        if (quantized) {
          for (let k = 0; k < entry.length; k += 2) {
            scores[entry[k]] += entry[k + 1];
          }
        } else {
          for (let t = 0; t < numTags; t++) {
            scores[t] += entry[t];
          }
        }
      }

      let bestIdx = 0;
      let bestScore = scores[0];
      for (let t = 1; t < numTags; t++) {
        if (scores[t] > bestScore) {
          bestScore = scores[t];
          bestIdx = t;
        }
      }
      const bestTag = this.tags[bestIdx];
      out[i] = bestTag;
      prev2 = prev1;
      prev1 = bestTag;
    }

    return out;
  }

  /**
   * Strategy B: General German clause-context separable-verb refinement.
   * Pure German grammatical rules (never dataset-specific, never forces prefix dictionaries):
   *   1. `zu` + infinitive `VERB` -> `PART` (`PTKZU`, not `PTKVZ`).
   *   2. Predicted `PTKVZ` immediately before `DET` -> `DET` (for `ein`) or `ADP` (prepositional NP).
   *   3. Fixed adverbial idioms (`hin und wieder`, `hin und her`, `ab und zu`) -> `ADV`.
   *   4. Copular linking verb (`bleibt`/`ist`/`wirkt`/`scheint`) + adjectival stem (`fest`, `offen`, `klar`, ...)
   *      when no non-copular lexical verb precedes it in the clause -> `ADJ`.
   *   5. Clause-final lowercase strong `PTKVZ` preceded by a finite verb in the same clause -> `PTKVZ`.
   */
  refineSeparableParticles(tokens: readonly string[], tags: readonly string[]): string[] {
    const out = [...tags];
    const n = tokens.length;

    const clauses: Array<[number, number]> = [];
    let clauseStart = 0;
    for (let i = 0; i < n; i++) {
      if (CLAUSE_BOUNDARY_PUNCT.has(tokens[i])) {
        if (i > clauseStart) clauses.push([clauseStart, i]);
        clauseStart = i + 1;
      }
    }
    if (clauseStart < n) clauses.push([clauseStart, n]);

    for (const [start, end] of clauses) {
      let firstVerbIdx = -1;
      for (let i = start; i < end; i++) {
        if (out[i] === "VERB" || out[i] === "AUX") {
          firstVerbIdx = i;
          break;
        }
      }

      for (let i = start; i < end; i++) {
        const tok = tokens[i];
        const low = tok.toLowerCase();
        const nextTok = i + 1 < end ? tokens[i + 1] : null;
        const nextTag = i + 1 < end ? out[i + 1] : null;
        const prevLow = i > start ? tokens[i - 1].toLowerCase() : "";

        if (out[i] === "PTKVZ") {
          // Rule 1: `zu` + infinitive verb is PTKZU, not PTKVZ
          if (low === "zu" && nextTag === "VERB") {
            out[i] = "PART";
            continue;
          }
          // Rule 2: Preposition/article immediately introducing a determiner NP ("vor dem", "an einem", "aus diesem")
          if (nextTag === "DET") {
            out[i] = low === "ein" ? "DET" : "ADP";
            continue;
          }
          // Rule 3: Fixed idioms ("hin und wieder", "hin und her", "ab und zu")
          const next2Low = i + 2 < end ? tokens[i + 2].toLowerCase() : "";
          if (
            nextTok &&
            nextTok.toLowerCase() === "und" &&
            ((low === "hin" && (next2Low === "wieder" || next2Low === "her")) ||
              (low === "ab" && next2Low === "zu"))
          ) {
            out[i] = "ADV";
            continue;
          }
          // Rule 4: Copular predicate adjective guard ("Die Koalition bleibt fest und geschlossen.")
          if (COPULAR_PREDICATE_ADJECTIVES.has(low)) {
            let hasOnlyCopularBefore = false;
            let hasNonCopularVerbBefore = false;
            for (let j = start; j < i; j++) {
              if (out[j] === "VERB" || out[j] === "AUX") {
                if (COPULAR_LINKING_VERBS.has(tokens[j].toLowerCase())) {
                  hasOnlyCopularBefore = true;
                } else {
                  hasNonCopularVerbBefore = true;
                }
              }
            }
            if (hasOnlyCopularBefore && !hasNonCopularVerbBefore) {
              out[i] = "ADJ";
              continue;
            }
          }
        }

        // Rule 5: Recover missed clause-final strong PTKVZ when clause has an earlier finite verb
        const isLastInClause = i === end - 1;
        if (
          isLastInClause &&
          (out[i] === "ADP" || out[i] === "ADV") &&
          /^[a-zäöüß]/.test(tok) &&
          CLAUSE_FINAL_STRONG_PTKVZ.has(low) &&
          firstVerbIdx !== -1 &&
          firstVerbIdx < i &&
          prevLow !== "und" &&
          prevLow !== "oder"
        ) {
          out[i] = "PTKVZ";
        }
      }
    }

    return out;
  }

  /**
   * Classify pre-tokenized surface forms, returning position-free labels aligned 1:1.
   */
  classifyTokenForms(
    forms: readonly string[],
    options: GermanClassifyOptions = {},
  ): PositionFreeTokenLabel[] {
    const strategy: GermanTaggingStrategy = options.strategy ?? "B";
    const dm = Boolean(options.discourseConnectivesAsConjunction);
    let tags = this.predictTags(forms);
    if (strategy === "B") {
      tags = this.refineSeparableParticles(forms, tags);
    }
    return forms.map((form, i) => ({
      linguisticTag: tags[i],
      visualCategory: mapGermanTagToVisual(form, tags[i], {
        discourseConnectivesAsConjunction: dm,
      }),
      isSeparableParticle: tags[i] === "PTKVZ",
    }));
  }

  /**
   * Classify a raw sentence, guaranteeing exact `sentence.slice(start, end) === text`.
   */
  classifySentence(
    sentence: string,
    options: GermanClassifyOptions = {},
  ): LinguisticTokenResult[] {
    const rawTokens = tokenizeGermanSurface(sentence);
    if (rawTokens.length === 0) return [];
    const labels = this.classifyTokenForms(
      rawTokens.map((t) => t.text),
      options,
    );
    return rawTokens.map((tok, i) => ({
      text: tok.text,
      start: tok.start,
      end: tok.end,
      linguisticTag: labels[i].linguisticTag,
      visualCategory: labels[i].visualCategory,
      isSeparableParticle: labels[i].isSeparableParticle,
    }));
  }
}
