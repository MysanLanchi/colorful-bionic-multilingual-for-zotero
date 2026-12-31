/**
 * Phase 6B — Default Public German Language Adapter (`de-compromise`)
 *
 * Implements `LanguageAdapter` using the MIT-licensed, rule-based, zero-network
 * `de-compromise` engine (pinned version `0.2.0`):
 *   - Works completely out of the box (no external weights, no Python, no network, no BYOM UI).
 *   - Pure JavaScript/TypeScript runtime compatible with Zotero 10 (Gecko 140) and Node.js.
 *   - Uses `tokenizeGermanSurface()` as the exact span anchor so every returned token satisfies
 *     `sentence.slice(t.start, t.end) === t.text` (never uses `indexOf` guessing).
 *   - Reuses position-free bounded LRU label caching (`BoundedCache`) isolated by adapter ID,
 *     model version, visual policy toggle, and canonical token sequence.
 *   - Preserves developer extensibility: custom adapters implementing `LanguageAdapter` can be
 *     plugged into `LanguageRuntimeManager` via `createGermanAdapter` and rebuilt from source.
 */
import de from "de-compromise";
import { BoundedCache } from "../../utils/boundedCache";
import type {
  ExternalSpanClassification,
  LanguageAdapter,
  LanguageAdapterClassifyOptions,
  LanguageAdapterHealth,
  LanguageAdapterStatus,
  LinguisticTokenResult,
  PositionFreeTokenLabel,
  TokenSpan,
  VisualPosCategory,
} from "../types";
import { mapTokensToExternalSpans, tokenizeGermanSurface } from "./tokenizer";
import {
  GERMAN_DISCOURSE_CONNECTIVE_ADVERBS,
  GERMAN_PUNCT_HIGHLIGHT,
} from "./visualMapping";

export const DE_COMPROMISE_ADAPTER_ID = "german-de-compromise";
export const DE_COMPROMISE_MODEL_VERSION = "de-compromise-0.2.0";

const DEFAULT_MAX_CACHE_ENTRIES = 512;

const PURE_PUNCT_OR_SYMBOL_RE = /^[^\p{L}\p{N}]+$/u;

interface DeCompromiseJsonTerm {
  text?: string;
  tags?: string[];
  offset?: {
    start?: number;
    length?: number;
  };
}

interface DeCompromiseJsonSentence {
  terms?: DeCompromiseJsonTerm[];
}

interface DeTermSpan {
  start: number;
  end: number;
  tags: string[];
}

export interface DeCompromiseGermanAdapterOptions {
  maxCacheEntries?: number;
}

const VISUAL_CATEGORY_PRIORITY: Record<VisualPosCategory, number> = {
  verb: 6,
  noun: 5,
  adjective: 4,
  adverb: 3,
  conjunction: 2,
  punctuation: 1,
  other: 0,
};

/**
 * Map `de-compromise` tag arrays onto the frozen 6 visual highlight categories + `"other"`.
 *
 * Priority matters because `de-compromise` assigns hierarchical tags such as:
 *   - `["Noun", "Pronoun"]` for personal pronouns (`ich`, `dich`, `er`, `sie`) -> MUST map to `"other"`
 *   - `["Verb", "PhrasalVerb", "Particle"]` for separable verb particles (`an`, `ein`, `auf`, `zurück`) -> `PTKVZ` / `"verb"`
 */
export function mapDeCompromiseTagsToVisual(
  surfaceForm: string,
  tags: readonly string[],
  options: LanguageAdapterClassifyOptions = {},
): PositionFreeTokenLabel {
  // Pure punctuation / symbol tokens never inherit spurious word tags (e.g. `§` tagged Adverb).
  if (PURE_PUNCT_OR_SYMBOL_RE.test(surfaceForm)) {
    return {
      linguisticTag: "PUNCT",
      visualCategory: GERMAN_PUNCT_HIGHLIGHT.has(surfaceForm) ? "punctuation" : "other",
      isSeparableParticle: false,
    };
  }

  const tagSet = new Set(tags);

  if (tagSet.has("PhrasalVerb") && tagSet.has("Particle")) {
    return {
      linguisticTag: "PTKVZ",
      visualCategory: "verb",
      isSeparableParticle: true,
    };
  }

  // Pronouns carry both `Noun` and `Pronoun` in `de-compromise`; check Pronoun before Noun.
  if (tagSet.has("Pronoun")) {
    return {
      linguisticTag: "PRON",
      visualCategory: "other",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Determiner")) {
    return {
      linguisticTag: "DET",
      visualCategory: "other",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Preposition")) {
    return {
      linguisticTag: "ADP",
      visualCategory: "other",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Conjunction")) {
    return {
      linguisticTag: "CCONJ",
      visualCategory: "conjunction",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Verb") || tagSet.has("Auxiliary") || tagSet.has("Modal")) {
    const isAux = tagSet.has("Auxiliary") || tagSet.has("Modal");
    return {
      linguisticTag: isAux ? "AUX" : "VERB",
      visualCategory: "verb",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Adjective")) {
    return {
      linguisticTag: "ADJ",
      visualCategory: "adjective",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Adverb")) {
    if (
      options.discourseConnectivesAsConjunction &&
      GERMAN_DISCOURSE_CONNECTIVE_ADVERBS.has(surfaceForm.toLowerCase())
    ) {
      return {
        linguisticTag: "ADV",
        visualCategory: "conjunction",
        isSeparableParticle: false,
      };
    }
    return {
      linguisticTag: "ADV",
      visualCategory: "adverb",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Value")) {
    return {
      linguisticTag: "NUM",
      visualCategory: "other",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("Date")) {
    return {
      linguisticTag: "DATE",
      visualCategory: "other",
      isSeparableParticle: false,
    };
  }

  if (tagSet.has("ProperNoun") || tagSet.has("Noun")) {
    return {
      linguisticTag: tagSet.has("ProperNoun") ? "PROPN" : "NOUN",
      visualCategory: "noun",
      isSeparableParticle: false,
    };
  }

  return {
    linguisticTag: "X",
    visualCategory: "other",
    isSeparableParticle: false,
  };
}

function extractDeCompromiseTerms(sentence: string): DeTermSpan[] {
  const doc = de(sentence);
  const rawJson = doc.json({
    offset: true,
    terms: {
      tags: true,
      offset: true,
      text: true,
    },
  }) as unknown as DeCompromiseJsonSentence[];

  const terms: DeTermSpan[] = [];
  if (!Array.isArray(rawJson)) return terms;

  for (const sent of rawJson) {
    if (!Array.isArray(sent?.terms)) continue;
    for (const term of sent.terms) {
      const start = term?.offset?.start;
      const length = term?.offset?.length;
      if (typeof start !== "number" || typeof length !== "number" || length <= 0) {
        continue;
      }
      terms.push({
        start,
        end: start + length,
        tags: Array.isArray(term.tags)
          ? term.tags.filter((t): t is string => typeof t === "string")
          : [],
      });
    }
  }
  return terms;
}

export class DeCompromiseGermanAdapter implements LanguageAdapter {
  readonly adapterId = DE_COMPROMISE_ADAPTER_ID;
  readonly language = "de" as const;
  readonly modelVersion = DE_COMPROMISE_MODEL_VERSION;

  private readonly cache: BoundedCache<string, readonly PositionFreeTokenLabel[]>;
  private status: LanguageAdapterStatus = "uninitialized";
  private lastError?: string;
  private initLatencyMs?: number;

  constructor(options: DeCompromiseGermanAdapterOptions = {}) {
    this.cache = new BoundedCache<string, readonly PositionFreeTokenLabel[]>(
      options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES,
    );
  }

  isReady(): boolean {
    return this.status === "ready";
  }

  init(): Promise<void> {
    if (this.status === "disposed") {
      return Promise.reject(new Error("DeCompromiseGermanAdapter has been disposed"));
    }
    if (this.status === "ready") {
      return Promise.resolve();
    }
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      // Lightweight readiness sanity check (synchronous, zero I/O, zero network)
      if (typeof de !== "function") {
        throw new Error("de-compromise engine failed to load");
      }
      this.status = "ready";
      this.lastError = undefined;
      this.initLatencyMs =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
      return Promise.resolve();
    } catch (err) {
      this.status = "failed";
      this.lastError = String((err as Error)?.message ?? err);
      return Promise.reject(err);
    }
  }

  classifySentence(
    sentence: string,
    options: LanguageAdapterClassifyOptions = {},
  ): LinguisticTokenResult[] {
    if (this.status !== "ready") return [];

    try {
      const raw = String(sentence ?? "");
      const rawTokens = tokenizeGermanSurface(raw);
      if (rawTokens.length === 0) return [];

      const forms = rawTokens.map((t) => t.text);
      const dmFlag = options.discourseConnectivesAsConjunction ? "dm1" : "dm0";
      const cacheKey = `${this.language}:${this.adapterId}:${this.modelVersion}:${dmFlag}:${forms.join("\u001F")}`;

      let labels = this.cache.get(cacheKey);
      if (!labels) {
        const deTerms = extractDeCompromiseTerms(raw);
        let cursor = 0;

        labels = rawTokens.map((tok) => {
          if (PURE_PUNCT_OR_SYMBOL_RE.test(tok.text)) {
            return {
              linguisticTag: "PUNCT",
              visualCategory: GERMAN_PUNCT_HIGHLIGHT.has(tok.text) ? "punctuation" : "other",
              isSeparableParticle: false,
            };
          }

          while (cursor < deTerms.length && deTerms[cursor].end <= tok.start) {
            cursor++;
          }

          let chosen: PositionFreeTokenLabel | null = null;
          let bestScore = -1;
          let scan = cursor;
          while (scan < deTerms.length && deTerms[scan].start < tok.end) {
            const dt = deTerms[scan];
            if (dt.end > tok.start) {
              const overlap = Math.min(dt.end, tok.end) - Math.max(dt.start, tok.start);
              const candidate = mapDeCompromiseTagsToVisual(tok.text, dt.tags, options);
              const exactBonus = dt.start === tok.start && dt.end === tok.end ? 10000 : 0;
              const score =
                exactBonus + VISUAL_CATEGORY_PRIORITY[candidate.visualCategory] * 1000 + overlap;
              if (score > bestScore) {
                bestScore = score;
                chosen = candidate;
              }
            }
            scan++;
          }

          return (
            chosen ?? {
              linguisticTag: "X",
              visualCategory: "other",
              isSeparableParticle: false,
            }
          );
        });

        this.cache.set(cacheKey, labels);
      }

      return rawTokens.map((tok, i) => ({
        text: tok.text,
        start: tok.start,
        end: tok.end,
        linguisticTag: labels![i].linguisticTag,
        visualCategory: labels![i].visualCategory,
        isSeparableParticle: labels![i].isSeparableParticle,
      }));
    } catch (err) {
      this.status = "failed";
      this.lastError = String((err as Error)?.message ?? err);
      return [];
    }
  }

  async classifySentenceAsync(
    sentence: string,
    options: LanguageAdapterClassifyOptions = {},
  ): Promise<LinguisticTokenResult[]> {
    if (this.status === "disposed" || this.status === "failed") return [];
    if (!this.isReady()) {
      try {
        await this.init();
      } catch {
        return [];
      }
    }
    return this.classifySentence(sentence, options);
  }

  classifyForExternalSpans(
    sentence: string,
    externalSpans: readonly TokenSpan[],
    options: LanguageAdapterClassifyOptions = {},
  ): ExternalSpanClassification[] {
    const internal = this.classifySentence(sentence, options);
    return mapTokensToExternalSpans(internal, externalSpans);
  }

  clearCache(): void {
    this.cache.clear();
  }

  dispose(): void {
    this.status = "disposed";
    this.cache.clear();
  }

  getHealth(): LanguageAdapterHealth {
    return {
      adapterId: this.adapterId,
      language: this.language,
      modelVersion: this.modelVersion,
      status: this.status,
      ready: this.isReady(),
      failed: this.status === "failed",
      lastError: this.lastError,
      initLatencyMs: this.initLatencyMs,
      cache: this.cache.getStats(),
    };
  }
}

export function createDefaultGermanAdapter(
  options?: DeCompromiseGermanAdapterOptions,
): LanguageAdapter {
  return new DeCompromiseGermanAdapter(options);
}
