export type {
  PDFPage,
  InternalRenderTask,
  Glyph,
  CanvasGraphics,
  ReaderControllerHandle,
  ShowTextPatchDiagnostics,
};

import type { PDFPageProxy } from "pdfjs-dist";
import type { CanvasGraphics } from "pdfjs-dist/types/src/display/canvas";

interface ShowTextPatchDiagnostics {
  ownerId: string;
  status:
    | "pending"
    | "patched"
    | "aborted-foreign-patch"
    | "tripped"
    | "init-timeout"
    | "disposed";
  active: boolean;
  tripped: boolean;
  tripReason: string | null;
  initTimedOut: boolean;
  initTimeoutReason: string | null;
  preDrawErrors: number;
  partialDrawErrors: number;
  recoveryCount: number;
  drawCalls: number;
  passthroughCalls: number;
  detectedSignature: "unknown" | "pdfjs-5.7-opIdx" | "legacy-glyphs";
  hookedPagesCount: number;
  preservedForeignHooks: number;
  discoveredVia: string | null;
  b1Status?: "inactive" | "active" | "fallback-only" | "foreign-patch-detected";
  b1ColdScans?: number;
  b1IncrementalScans?: number;
  b1WarmHits?: number;
  b1FallbackCount?: number;
  b1OpHits?: number;
  b1BlocksClassified?: number;
  sentenceCacheSize?: number;
  sentenceCacheHits?: number;
  sentenceCacheEvictions?: number;
  themeMode?: boolean;
  activeThemeId?: string | null;
  activeAppearance?: "light" | "dark" | null;
  activeBionicRatio?: number | null;
  languageMode?: "auto" | "en" | "de" | "off" | null;
  effectiveLanguage?: "en" | "de" | "unsupported" | "off" | null;
  languageSource?: string | null;
  languageDetail?: string | null;
  germanModelReady?: boolean;
  germanModelLoaded?: boolean;
  germanModelLoading?: boolean;
  germanModelFailed?: boolean;
  germanModelLoadAttempts?: number;
  germanModelActiveLeases?: number;
  germanModelInitMs?: number | null;
}

interface ReaderControllerHandle {
  ownerId: string;
  dispose: () => void;
  getDiagnostics: () => ShowTextPatchDiagnostics;
  // Strictly compiled ONLY when `__CB_ENABLE_TEST_HOOKS__ === true` (dead-code eliminated in production XPIs)
  __injectTestFault?: (mode: "none" | "pre-draw" | "partial-draw" | "b1-error") => void;
}

declare global {
  const __CB_ENABLE_TEST_HOOKS__: boolean;
  interface Window {
    __BIONIC_READER_ENABLED?: boolean;
    __BIONIC_PARSING_OFFSET?: number;
    __BIONIC_OPACITY_CONTRAST?: number;
    __BIONIC_WEIGHT_CONTRAST?: number;
    __BIONIC_WEIGHT_OFFSET?: number;
    __BIONIC_HIGHLIGHT_VERBS?: boolean;
    __BIONIC_VERB_HIGHLIGHT_COLOR?: string;
    __BIONIC_HIGHLIGHT_NOUNS?: boolean;
    __BIONIC_NOUN_HIGHLIGHT_COLOR?: string;
    __BIONIC_HIGHLIGHT_CONJUNCTIONS?: boolean;
    __BIONIC_CONJUNCTION_HIGHLIGHT_COLOR?: string;
    __BIONIC_HIGHLIGHT_PUNCTUATION?: boolean;
    __BIONIC_PUNCTUATION_BOLD?: boolean;
    __BIONIC_PUNCTUATION_HIGHLIGHT_COLOR?: string;
    __BIONIC_HIGHLIGHT_ADJECTIVES?: boolean;
    __BIONIC_ADJECTIVE_HIGHLIGHT_COLOR?: string;
    __BIONIC_HIGHLIGHT_ADVERBS?: boolean;
    __BIONIC_ADVERB_HIGHLIGHT_COLOR?: string;
    __BIONIC_RATIO__?: number;
    __CB_THEME_MODE__?: boolean;
    __CB_EFFECTIVE_THEME_ID__?: string;
    __CB_THEME_PROVENANCE__?: string;
    __CB_OPENING_CONTEXT_SOURCE__?: string | null;
    __CB_OPENING_CONTEXT_CONFIDENCE__?: "confirmed" | "manual" | "inferred-heuristic" | "none";
    __CB_READER_APPEARANCE__?: "light" | "dark";
    __CB_LANGUAGE_MODE__?: "auto" | "en" | "de" | "off";
    __CB_EFFECTIVE_LANGUAGE__?: "en" | "de" | "unsupported" | "off";
    __CB_LANGUAGE_SOURCE__?: string;
    __CB_LANGUAGE_DETAIL__?: string;
    __CB_LANGUAGE_EPOCH__?: number;
    __CB_GERMAN_MODEL_READY__?: boolean;
    __CB_GERMAN_MODEL_VERSION__?: string;
    __CB_LANGUAGE_BRIDGE__?: {
      reportPageText: (
        pageText: string,
        pageKey?: string,
        isComplete?: boolean,
      ) => {
        effectiveLanguage: "en" | "de" | "unsupported" | "off";
        source: string;
        detail: string;
        changed: boolean;
        germanReady: boolean;
      };
      classifyGermanSentence: (sentence: string) => Array<{
        text: string;
        start: number;
        end: number;
        linguisticTag: string;
        visualCategory:
          | "noun"
          | "verb"
          | "conjunction"
          | "adjective"
          | "adverb"
          | "punctuation"
          | "other";
        isSeparableParticle: boolean;
      }>;
      requestGermanInit: () => void;
      getGermanStatus: () => {
        loaded: boolean;
        loading: boolean;
        failed: boolean;
        loadAttempts: number;
        activeLeaseCount: number;
        lastError?: string;
        initMs?: number;
      };
    };
    __CB_READER_CONTROLLER__?: ReaderControllerHandle;
  }
}

declare interface PDFPage {
  id?: number;
  pdfPage?: PDFPageProxy;
  canvas?: HTMLCanvasElement;
}

declare interface InternalRenderTask {
  gfx: any;
}

declare interface Glyph {
  unicode: string;
  isSpace?: boolean;
}
