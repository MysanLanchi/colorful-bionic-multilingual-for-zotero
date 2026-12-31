/**
 * Phase 4B — Formal Language Adapter Architecture Contracts
 *
 * Shared, language-agnostic interfaces decoupling language-specific NLP pipelines
 * from `PageTextPlan`, `ThemeRuntime`, and PDF Canvas rendering.
 *
 * Design invariants:
 * - Zero Node.js-specific dependencies (safe for Zotero 10 Gecko 140 sandbox & Node.js).
 * - Preserves the 6 frozen visual highlight categories + `"other"` (1:1 compatible with
 *   `PosLabel` in `src/utils/nlp.ts`, without modifying `src/utils/nlp.ts`).
 * - Every returned token span `{ start, end }` MUST refer to exact character offsets
 *   in the ORIGINAL unmodified input string (`rawInput.slice(start, end) === text`).
 * - Duplicate surface words are identified strictly by character span offsets, NEVER
 *   by `String.prototype.indexOf` guessing.
 */

export type SupportedLanguageCode = "en" | "de";
export type ResolvedLanguageCode = SupportedLanguageCode | "unsupported";

export type VisualPosCategory =
  | "noun"
  | "verb"
  | "conjunction"
  | "adjective"
  | "adverb"
  | "punctuation"
  | "other";

export interface TokenSpan {
  /** Exact surface slice from the original unmodified input string. */
  text: string;
  /** Inclusive 0-based UTF-16 code-unit start offset in the original input string. */
  start: number;
  /** Exclusive 0-based UTF-16 code-unit end offset in the original input string. */
  end: number;
}

export interface LinguisticTokenResult extends TokenSpan {
  /** Language-specific or universal linguistic tag (e.g. `PTKVZ`, `NOUN`, `VERB`, `AUX`). */
  linguisticTag: string;
  /** Visual category mapped via the language's auditable Visual Category Mapping spec. */
  visualCategory: VisualPosCategory;
  /** True when the token is a confirmed separable verb particle (`PTKVZ`). */
  isSeparableParticle: boolean;
  /** Optional model confidence in [0, 1]. */
  confidence?: number;
}

export interface PositionFreeTokenLabel {
  linguisticTag: string;
  visualCategory: VisualPosCategory;
  isSeparableParticle: boolean;
  confidence?: number;
}

/**
 * Result of mapping internal NLP tokens onto external `PageTextPlan` spans
 * strictly via character-offset overlap (never via string search).
 */
export interface ExternalSpanClassification extends TokenSpan {
  visualCategory: VisualPosCategory;
  linguisticTag: string;
  isSeparableParticle: boolean;
  /** Indices of overlapping internal NLP tokens (1:1 in the common case, >1 on compound splits). */
  sourceTokenIndices: number[];
  /** True when every overlapping internal token came from exact offset overlap. */
  spanMapped: boolean;
}

export interface LanguageAdapterClassifyOptions {
  /** Optional visual policy toggle for German discourse connectives (default: `false`). */
  discourseConnectivesAsConjunction?: boolean;
}

export interface LanguageAdapterCacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
}

export type LanguageAdapterStatus =
  | "uninitialized"
  | "loading"
  | "ready"
  | "failed"
  | "disposed";

export interface LanguageAdapterHealth {
  adapterId: string;
  language: SupportedLanguageCode;
  modelVersion: string;
  status: LanguageAdapterStatus;
  ready: boolean;
  failed: boolean;
  lastError?: string;
  initLatencyMs?: number;
  cache: LanguageAdapterCacheStats;
}

export interface LanguageAdapter {
  readonly adapterId: string;
  readonly language: SupportedLanguageCode;
  readonly modelVersion: string;

  /** Explicit lazy initialization (idempotent, shares underlying model singleton). */
  init(): Promise<void>;

  /** Synchronous readiness check (true iff model is initialized and healthy). */
  isReady(): boolean;

  /**
   * Classify a single reconstructed sentence/clause synchronously once initialized.
   * Returned token spans MUST satisfy `sentence.slice(t.start, t.end) === t.text`.
   * On adapter failure or uninitialized state, returns `[]` safely without throwing.
   */
  classifySentence(
    sentence: string,
    options?: LanguageAdapterClassifyOptions,
  ): LinguisticTokenResult[];

  /**
   * Convenience async variant that lazily initializes on first call, then classifies.
   * Never throws into PDF rendering callers; degrades safely to `[]` on error.
   */
  classifySentenceAsync(
    sentence: string,
    options?: LanguageAdapterClassifyOptions,
  ): Promise<LinguisticTokenResult[]>;

  /** Release adapter caches and decrement / release model resources cleanly. */
  dispose(): void;

  /** Live runtime diagnostics for health checks, caching, and circuit-breakers. */
  getHealth(): LanguageAdapterHealth;
}
