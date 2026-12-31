/**
 * Phase 4B — Formal German Language Adapter
 *
 * Implements `LanguageAdapter` using:
 *   - Independent German tokenizer (`tokenizeGermanSurface`) preserving exact original text spans
 *   - Frozen `Perceptron-DE-lite` Strategy B (`GermanPerceptronTagger`)
 *   - Shared lazy singleton model lifecycle (`GermanModelManager`)
 *   - Position-free bounded LRU label cache (`BoundedCache`) isolated by language, adapterId,
 *     modelVersion, strategy, visual policy flags, and canonical token sequence
 *   - Safe failure degradation (`[]` on failure, never crashes callers or English NLP)
 *
 * Strictly pure TypeScript (ZERO Node.js dependencies).
 * NOT integrated into PDF Reader runtime in Phase 4B.
 */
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
} from "../types";
import {
  DEFAULT_CUSTOM_GERMAN_MODEL_VERSION,
  GermanModelManager,
  type GermanModelLease,
} from "./modelLoader";
import type { GermanTaggingStrategy } from "./perceptronTagger";
import { mapTokensToExternalSpans, tokenizeGermanSurface } from "./tokenizer";

export interface GermanLanguageAdapterOptions {
  modelManager: GermanModelManager;
  strategy?: GermanTaggingStrategy;
  maxCacheEntries?: number;
  /** If true, calling `dispose()` on this adapter also disposes the underlying modelManager when leases hit 0. */
  releaseModelWhenIdle?: boolean;
}

const DEFAULT_MAX_CACHE_ENTRIES = 512;

export class GermanLanguageAdapter implements LanguageAdapter {
  readonly adapterId = "german-perceptron-lite";
  readonly language = "de" as const;
  readonly modelVersion: string;

  private readonly modelManager: GermanModelManager;
  private readonly strategy: GermanTaggingStrategy;
  private readonly releaseModelWhenIdle: boolean;
  private readonly cache: BoundedCache<string, readonly PositionFreeTokenLabel[]>;

  private status: LanguageAdapterStatus = "uninitialized";
  private lease: GermanModelLease | null = null;
  private initPromise: Promise<void> | null = null;
  private lifecycleEpoch = 0;
  private lastError?: string;
  private initLatencyMs?: number;

  constructor(options: GermanLanguageAdapterOptions) {
    this.modelManager = options.modelManager;
    this.modelVersion =
      options.modelManager.modelVersion || DEFAULT_CUSTOM_GERMAN_MODEL_VERSION;
    this.strategy = options.strategy ?? "B";
    this.releaseModelWhenIdle = Boolean(options.releaseModelWhenIdle);
    this.cache = new BoundedCache<string, readonly PositionFreeTokenLabel[]>(
      options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES,
    );
  }

  private isDisposed(): boolean {
    return this.status === "disposed";
  }

  isReady(): boolean {
    return (
      this.status === "ready" &&
      this.lease !== null &&
      this.modelManager.hasLease(this.lease.token) &&
      this.modelManager.isLoaded()
    );
  }

  init(): Promise<void> {
    if (this.isDisposed()) {
      return Promise.reject(new Error("GermanLanguageAdapter has been disposed"));
    }
    if (this.isReady()) return Promise.resolve();
    if (this.initPromise) return this.initPromise;

    const myEpoch = this.lifecycleEpoch;
    // Drop any stale lease invalidated by an external modelManager.dispose().
    if (this.lease && !this.modelManager.hasLease(this.lease.token)) {
      this.lease = null;
    }

    this.status = "loading";
    let task!: Promise<void>;
    task = (async () => {
      let acquiredLease: GermanModelLease | null = null;
      try {
        if (this.lease && this.modelManager.hasLease(this.lease.token)) {
          await this.modelManager.load();
        } else {
          acquiredLease = await this.modelManager.acquireLease();
        }

        // Invariant: a disposed adapter MUST NOT be reactivated or retain any lease.
        if (this.isDisposed() || myEpoch !== this.lifecycleEpoch) {
          if (acquiredLease) {
            acquiredLease.release({ autoDisposeWhenZero: this.releaseModelWhenIdle });
            acquiredLease = null;
          }
          throw new Error("GermanLanguageAdapter was disposed during initialization");
        }

        // Invariant: one adapter instance may hold at most one active lease.
        if (acquiredLease) {
          if (this.lease && this.lease.token !== acquiredLease.token) {
            acquiredLease.release({ autoDisposeWhenZero: this.releaseModelWhenIdle });
          } else {
            this.lease = acquiredLease;
          }
          acquiredLease = null;
        }

        this.status = "ready";
        this.lastError = undefined;
        this.initLatencyMs = this.modelManager.getStatus().lastMetrics?.totalInitMs;
      } catch (err) {
        if (acquiredLease) {
          acquiredLease.release({ autoDisposeWhenZero: this.releaseModelWhenIdle });
          acquiredLease = null;
        }
        if (!this.isDisposed() && myEpoch === this.lifecycleEpoch) {
          this.status = "failed";
          this.lastError = String((err as Error)?.message ?? err);
        }
        throw err;
      } finally {
        if (this.initPromise === task) {
          this.initPromise = null;
        }
      }
    })();

    this.initPromise = task;
    return task;
  }

  /**
   * Synchronously classify a sentence once initialized.
   *
   * Span integrity guarantee:
   *   - Tokenizes ORIGINAL unmodified `sentence` first.
   *   - Looks up / stores ONLY position-free labels in bounded LRU cache.
   *   - Projects fresh `{ text, start, end, ... }` onto raw offsets on every call.
   *   - Never throws into callers; degrades safely to `[]` if not ready or failed.
   */
  classifySentence(
    sentence: string,
    options: LanguageAdapterClassifyOptions = {},
  ): LinguisticTokenResult[] {
    if (!this.isReady()) return [];
    const tagger = this.modelManager.getLoadedInstance();
    if (!tagger) return [];

    try {
      const raw = String(sentence ?? "");
      const rawTokens = tokenizeGermanSurface(raw);
      if (rawTokens.length === 0) return [];

      const forms = rawTokens.map((t) => t.text);
      const dmFlag = options.discourseConnectivesAsConjunction ? "dm1" : "dm0";
      const cacheKey = `${this.language}:${this.adapterId}:${this.modelVersion}:${this.strategy}:${dmFlag}:${forms.join("\u001F")}`;

      let labels = this.cache.get(cacheKey);
      if (!labels) {
        labels = tagger.classifyTokenForms(forms, {
          strategy: this.strategy,
          discourseConnectivesAsConjunction: Boolean(options.discourseConnectivesAsConjunction),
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

  /**
   * Lazily initializes on first German call, then classifies. Never throws; returns `[]` on error.
   */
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

  /**
   * Convenience bridge for future `PageTextPlan` integration:
   * classifies raw sentence text and maps results onto external token spans strictly by
   * character-offset overlap (never via string search).
   */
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
    this.lifecycleEpoch++;
    this.status = "disposed";
    this.initPromise = null;
    this.cache.clear();
    if (this.lease) {
      const leaseToRelease = this.lease;
      this.lease = null;
      leaseToRelease.release({ autoDisposeWhenZero: this.releaseModelWhenIdle });
    }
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
