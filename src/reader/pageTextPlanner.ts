/**
 * Phase 2C.1 Production B1 Inline PageTextPlanner
 *
 * Key invariants:
 * - Strictly READ-ONLY on PDF.js `operatorList` and `Glyph` objects (never mutates or reorders).
 * - Stored in a `WeakMap<object, PageTextPlan>` keyed by `operatorList` for automatic GC on
 *   page/tab/split-view close and O(1) warm hit on zoom/repaint.
 * - TRUE incremental scanning for streaming chunks (`lastChunk: false -> true`):
 *   scans ONLY newly appended ops `[prevScannedLen, len)` and reclassifies ONLY the open
 *   tail block + new blocks (zero redundant full-page recomputation of earlier completed blocks).
 * - Preserves lexical compound hyphens (`state-owned`, `rule-based`, `difference-in-differences`,
 *   `principal-agent`, `cross-border`, `non-state`, `state-led`) while stripping typesetting
 *   line-wrap hyphens (`insti-` + `tutionalization`).
 * - Defaults to fixed TJ space threshold `-100`, with optional guarded width-adaptive mode.
 */
import nlp from "compromise";
import {
  classifySentenceTokens,
  isPureNumericOrSymbolText,
  SentencePosCache,
  type PosLabel,
} from "../utils/nlp";
import {
  DEFAULT_SPACE_KERNING_THRESHOLD,
  expandLigaturesForText,
} from "./pdfText";
import {
  DEFAULT_PDFJS_OPS,
  type PdfJsOperatorListLike,
  type PdfJsOpsMap,
} from "./pdfjsAdapter";

export interface PlannedGlyphEntry {
  tokenIndex: number;
  text: string;
  label: PosLabel;
  boldWordText?: string;
  boldWordLength?: number;
  glyphCharStart?: number;
  glyphCharEnd?: number;
}

/**
 * Horizontal visual gap bounds (in `em`, relative to `effFontSize`) permitting
 * same-line stitching of consecutive `showText` ops into one logical word:
 * - Lower bound `-0.15 em` accommodates realistic negative kerning (e.g. `AV`/`To`/`f`)
 *   while rejecting duplicate overwrites, pseudo-bold overprints, and reverse jumps.
 * - Upper bound `+0.11 em` preserves PLOS/InDesign per-word `moveText` spaces (`>= ~0.19 em`).
 */
export const SAME_WORD_STITCH_MIN_EM = -0.15;
export const SAME_WORD_STITCH_MAX_EM = 0.11;

const SUBWORD_HYPHEN_CHARS = new Set([
  "-",
  "\u00AD",
  "\u2010",
  "\u2011",
  "\u2013",
  "\u2014",
]);
const SUBWORD_SEPARATOR_RE = /^(?:\s+|[\p{P}\p{Sm}\p{Sc}\p{Sk}\p{So}]+)$/u;

export interface PageTextPlannerOptions {
  ops?: PdfJsOpsMap;
  spaceKerningThreshold?: number;
  tjThresholdMode?: "fixed" | "adaptive-width";
  sentenceCache?: SentencePosCache;
}

export interface PageTextPlannerStats {
  coldScans: number;
  incrementalScans: number;
  warmHits: number;
  blocksClassified: number;
  pureNumericBlocksSkipped: number;
  invalidations: number;
}

interface ExtractedOpToken {
  text: string;
  glyphIndices: number[];
}

interface ScannedShowTextOp {
  opIdx: number;
  x: number;
  y: number;
  fontSize: number;
  sameLineAsPrev: boolean;
  visualGapFromPrev: number | null;
  tokens: ExtractedOpToken[];
  startsWithSpace: boolean;
  endsWithSpace: boolean;
  charAdvanceUnits: number;
  glyphCount: number;
}

interface LayoutBlock {
  kind: "body" | "footnote" | "table-cell";
  ops: ScannedShowTextOp[];
  classified: boolean;
  tokenIndexBase: number;
}

interface CursorState {
  // Text Line Matrix (Tlm) anchor — updated by BT / Tm / Td / TD / T*, NOT by showText advance.
  lineX: number;
  lineY: number;
  // Current text drawing cursor (Tm) — reset to (lineX, lineY) on BT/Tm/Td/TD/T*,
  // and advanced horizontally by textSpaceAdvance after each showText op.
  curX: number;
  curY: number;
  curFontSize: number;
  tmScaleX: number;
  tmScaleY: number;
  charSpacing: number;
  leading: number;
  prevColX: number | null;
  prevY: number | null;
  prevFontSize: number;
  prevEndX: number | null;
}

export interface GermanSentenceTokenLike {
  text: string;
  start: number;
  end: number;
  visualCategory: PosLabel;
  isSeparableParticle?: boolean;
}

export interface PagePlanLanguageContext {
  language?: "en" | "de" | "unsupported" | "off";
  germanReady?: boolean;
  germanModelVersion?: string;
  pageKey?: string;
  germanClassifier?:
    | ((sentence: string) => ReadonlyArray<GermanSentenceTokenLike>)
    | null;
  onPageTextSample?: (
    sampleText: string,
    meta?: { pageKey?: string; isComplete?: boolean },
  ) =>
    | {
        effectiveLanguage: "en" | "de" | "unsupported" | "off";
        germanReady?: boolean;
      }
    | void;
}

export interface PageTextPlan {
  scannedLen: number;
  lastChunk: boolean;
  spaceThreshold: number;
  tjThresholdMode: "fixed" | "adaptive-width";
  language: "en" | "de" | "unsupported" | "off";
  germanReady: boolean;
  germanModelVersion: string;
  pageTextSampled: boolean;
  sampledTokenCount: number;
  sampledLastChunk: boolean;
  blockCount: number;
  nextTokenIndex: number;
  cursor: CursorState;
  blocks: LayoutBlock[];
  opGlyphMaps: Map<number, Map<number, PlannedGlyphEntry>>;
}

const LEXICAL_HYPHEN_PREFIXES = new Set([
  "state", "rule", "cross", "non", "anti", "post", "pre", "co", "re",
  "multi", "inter", "intra", "sub", "semi", "quasi", "self", "long",
  "short", "high", "low", "well", "ill", "mid", "macro", "micro",
  "principal", "difference", "fixed", "party", "policy", "market",
  "supply", "demand", "trade", "decision", "nation", "peace",
]);

const LEXICAL_HYPHEN_SUFFIXES = new Set([
  "owned", "led", "based", "level", "term", "border", "state", "agent",
  "differences", "effects", "making", "building", "driven", "oriented",
  "specific", "wide", "scale", "sector", "side", "run", "in",
]);

const GERMAN_TRUNCATED_COMPOUND_FOLLOWERS = new Set([
  "und",
  "oder",
  "sowie",
  "bzw",
  "bzw.",
  "wie",
  "bis",
]);

/**
 * Decide how to handle a cross-line trailing hyphen:
 * - `"preserve"`: lexical compound hyphen (e.g. `Nord-Süd-\nKonflikt`, `state-\nowned`)
 * - `"strip"`: typesetting line-wrap soft hyphen (e.g. `Außen-\nwirtschaftspolitik`, `insti-\ntutionalization`)
 * - `"separate"`: truncated German compound followed by conjunction (`Außen-\nund Sicherheitspolitik`)
 */
export function resolveCrossLineHyphenAction(
  leftPart: string,
  rightPart: string,
  language: "en" | "de" | "unsupported" | "off" = "en",
): "preserve" | "strip" | "separate" {
  const leftNfc = leftPart.normalize("NFC");
  const rightNfc = rightPart.normalize("NFC");
  if (language === "de") {
    const left = leftNfc.replace(/-+$/, "");
    const rightLow = rightNfc.toLowerCase();
    if (GERMAN_TRUNCATED_COMPOUND_FOLLOWERS.has(rightLow)) {
      return "separate";
    }
    if (left.includes("-")) {
      return "preserve";
    }
    if (/^\p{Lu}/u.test(rightNfc)) {
      return "preserve";
    }
    if (/^[A-ZÄÖÜ0-9]{2,}$/u.test(left)) {
      return "preserve";
    }
    return "strip";
  }
  return shouldPreserveCrossLineHyphen(leftNfc, rightNfc) ? "preserve" : "strip";
}

/**
 * Decide whether a cross-line hyphen belongs to a lexical compound (preserve `-`)
 * or a typesetting line wrap (strip `-`).
 */
export function shouldPreserveCrossLineHyphen(
  leftPart: string,
  rightPart: string,
): boolean {
  const left = leftPart.replace(/-+$/, "");
  const leftLow = left.toLowerCase();
  const rightLow = rightPart.toLowerCase();

  if (leftLow.includes("-")) return true;
  if (LEXICAL_HYPHEN_PREFIXES.has(leftLow) || LEXICAL_HYPHEN_SUFFIXES.has(rightLow)) {
    return true;
  }
  if (/^[A-Z]/.test(rightPart)) return true;

  const joined = leftLow + rightLow;
  const joinedTerms = (nlp(joined).json()[0]?.terms ?? []) as Array<{ tags?: string[] }>;
  const joinedKnown = joinedTerms[0]?.tags?.some((t) =>
    ["Verb", "Noun", "Adjective", "Adverb", "Conjunction", "Preposition"].includes(t),
  );
  const leftKnown = nlp(leftLow).has("(#Noun|#Verb|#Adjective|#Adverb|#Preposition)");
  const rightKnown = nlp(rightLow).has("(#Noun|#Verb|#Adjective|#Adverb|#Preposition)");

  return Boolean(leftKnown && rightKnown && !joinedKnown);
}

/**
 * Resolve effective TJ kerning threshold for a single glyph array.
 * Default mode is `fixed` (`-100`). Optional `adaptive-width` conservatively falls
 * back to `baseThreshold` whenever glyph widths are missing or out of sane range.
 */
export function resolveOpSpaceThreshold(
  glyphs: unknown[],
  baseThreshold: number,
  mode: "fixed" | "adaptive-width",
): number {
  if (mode !== "adaptive-width") {
    return baseThreshold;
  }
  let widthSum = 0;
  let widthCount = 0;
  for (const item of glyphs) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { width?: unknown }).width === "number"
    ) {
      const w = (item as { width: number }).width;
      if (w >= 250 && w <= 900) {
        widthSum += w;
        widthCount++;
      }
    }
  }
  if (widthCount < 3) {
    return baseThreshold;
  }
  const meanW = widthSum / widthCount;
  const adaptive = -Math.round(meanW * 0.26);
  // Conservative safety clamp
  return Math.max(-200, Math.min(-75, adaptive));
}

function extractShowTextTokens(
  glyphs: unknown[],
  spaceThreshold: number,
): {
  tokens: ExtractedOpToken[];
  startsWithSpace: boolean;
  endsWithSpace: boolean;
  charAdvanceUnits: number;
  glyphCount: number;
} {
  const tokens: ExtractedOpToken[] = [];
  let curText = "";
  let curGlyphIndices: number[] = [];
  let startsWithSpace = false;
  let endsWithSpace = false;

  const flush = () => {
    if (!curText) return;
    tokens.push({ text: curText, glyphIndices: curGlyphIndices });
    curText = "";
    curGlyphIndices = [];
  };

  for (let i = 0; i < glyphs.length; i++) {
    const item = glyphs[i];
    if (typeof item === "number") {
      if (item < spaceThreshold) {
        if (tokens.length === 0 && !curText) startsWithSpace = true;
        flush();
        endsWithSpace = true;
      }
      continue;
    }
    const raw = (item as { unicode?: string } | null)?.unicode ?? "";
    if (!raw) continue;
    if (/^\s+$/.test(raw)) {
      if (tokens.length === 0 && !curText) startsWithSpace = true;
      flush();
      endsWithSpace = true;
      continue;
    }
    endsWithSpace = false;

    if (/^[.,;?!()[\]:"„“”‘’«»<>+=]$/.test(raw)) {
      if (raw === "." && curText.length >= 1 && /^[A-Za-z](?:\.[A-Za-z])?$/.test(curText)) {
        curText += ".";
        curGlyphIndices.push(i);
        continue;
      }
      const nextItem = glyphs[i + 1] as { unicode?: string } | undefined;
      if (
        raw === "." &&
        /^\d+$/.test(curText) &&
        nextItem &&
        typeof nextItem === "object" &&
        /^\d$/.test(nextItem.unicode ?? "")
      ) {
        curText += ".";
        curGlyphIndices.push(i);
        continue;
      }
      flush();
      tokens.push({ text: raw, glyphIndices: [i] });
      continue;
    }

    curText += expandLigaturesForText(raw);
    curGlyphIndices.push(i);
  }
  flush();

  let charAdvanceUnits = 0;
  let glyphCount = 0;
  for (const item of glyphs) {
    if (typeof item === "number") {
      charAdvanceUnits -= item / 1000;
    } else if (item && typeof item === "object") {
      const gObj = item as { unicode?: string; width?: number };
      glyphCount++;
      if (typeof gObj.width === "number" && gObj.width > 0) {
        charAdvanceUnits += gObj.width / 1000;
      } else if (gObj.unicode) {
        charAdvanceUnits += 0.52 * gObj.unicode.length;
      }
    }
  }

  return { tokens, startsWithSpace, endsWithSpace, charAdvanceUnits, glyphCount };
}

export class PageTextPlanner {
  private readonly planCache = new WeakMap<object, PageTextPlan>();
  private readonly ops: PdfJsOpsMap;
  private readonly spaceThreshold: number;
  private readonly tjThresholdMode: "fixed" | "adaptive-width";
  private readonly sentenceCache: SentencePosCache;

  private readonly stats: PageTextPlannerStats = {
    coldScans: 0,
    incrementalScans: 0,
    warmHits: 0,
    blocksClassified: 0,
    pureNumericBlocksSkipped: 0,
    invalidations: 0,
  };

  constructor(options: PageTextPlannerOptions = {}) {
    this.ops = options.ops ?? DEFAULT_PDFJS_OPS;
    this.spaceThreshold =
      options.spaceKerningThreshold ?? DEFAULT_SPACE_KERNING_THRESHOLD;
    this.tjThresholdMode = options.tjThresholdMode ?? "fixed";
    this.sentenceCache = options.sentenceCache ?? new SentencePosCache(512);
  }

  getStats(): PageTextPlannerStats {
    return { ...this.stats };
  }

  getSentenceCacheStats() {
    return this.sentenceCache.getStats();
  }

  clearCaches(): void {
    this.sentenceCache.clear();
  }

  /**
   * Plan or incrementally extend `operatorList` without mutating it.
   * - Same `operatorList`, same `fnArray.length`, and same language/model state -> O(1) `WeakMap` hit.
   * - Streaming chunk growth -> scans ONLY `[prevLen, len)` and classifies ONLY new/open tail blocks.
   * - Language switch or German model becoming ready -> cleanly invalidates and reclassifies.
   */
  planOperatorList(
    operatorList: PdfJsOperatorListLike,
    context?: PagePlanLanguageContext,
  ): PageTextPlan {
    const len = operatorList.fnArray.length;
    let targetLang: "en" | "de" | "unsupported" | "off" = context?.language ?? "en";
    let targetGermanReady = Boolean(context?.germanReady);
    const targetModelVer = context?.germanModelVersion ?? "";
    let plan = this.planCache.get(operatorList);

    const contextMatches = Boolean(
      plan &&
        plan.spaceThreshold === this.spaceThreshold &&
        plan.tjThresholdMode === this.tjThresholdMode &&
        plan.language === targetLang &&
        (targetLang !== "de" ||
          (plan.germanReady === targetGermanReady &&
            plan.germanModelVersion === targetModelVer)),
    );

    if (plan && plan.scannedLen === len && contextMatches) {
      this.stats.warmHits++;
      return plan;
    }

    let startOpIdx = 0;
    let dirtyStartBlockIdx = 0;

    if (plan && len > plan.scannedLen && contextMatches) {
      // Incremental chunk extension: preserve all earlier completed blocks untouched!
      startOpIdx = plan.scannedLen;
      dirtyStartBlockIdx = Math.max(0, plan.blocks.length - 1);
      // Mark ONLY the open tail block dirty in case the new chunk continues it
      if (plan.blocks[dirtyStartBlockIdx]) {
        plan.blocks[dirtyStartBlockIdx].classified = false;
        // Rewind nextTokenIndex strictly to the tail block's base
        plan.nextTokenIndex = plan.blocks[dirtyStartBlockIdx].tokenIndexBase;
      }
      this.stats.incrementalScans++;
    } else {
      if (plan) {
        this.stats.invalidations++;
      } else {
        this.stats.coldScans++;
      }
      plan = {
        scannedLen: 0,
        lastChunk: false,
        spaceThreshold: this.spaceThreshold,
        tjThresholdMode: this.tjThresholdMode,
        language: targetLang,
        germanReady: targetGermanReady,
        germanModelVersion: targetModelVer,
        pageTextSampled: false,
        sampledTokenCount: 0,
        sampledLastChunk: false,
        blockCount: 0,
        nextTokenIndex: 0,
        cursor: {
          lineX: 0,
          lineY: 0,
          curX: 0,
          curY: 0,
          curFontSize: 11,
          tmScaleX: 1,
          tmScaleY: 1,
          charSpacing: 0,
          leading: 0,
          prevColX: null,
          prevY: null,
          prevFontSize: 11,
          prevEndX: null,
        },
        blocks: [{ kind: "body", ops: [], classified: false, tokenIndexBase: 0 }],
        opGlyphMaps: new Map(),
      };
      this.planCache.set(operatorList, plan);
    }

    const cursor = plan.cursor;

    // Scan ONLY the unscanned suffix [startOpIdx, len)
    for (let opIdx = startOpIdx; opIdx < len; opIdx++) {
      const fn = operatorList.fnArray[opIdx];
      const args = operatorList.argsArray[opIdx];

      if (fn === this.ops.beginText) {
        // PDF BT resets both Tlm and Tm to identity; clear prevEndX so distinct BT objects
        // never stitch words together while still preserving sentence flow if adjacent.
        cursor.lineX = 0;
        cursor.lineY = 0;
        cursor.curX = 0;
        cursor.curY = 0;
        cursor.tmScaleX = 1;
        cursor.tmScaleY = 1;
        cursor.prevEndX = null;
        cursor.prevY = null;
        cursor.prevColX = null;
      } else if (fn === this.ops.endText) {
        cursor.prevEndX = null;
      } else if (fn === this.ops.setCharSpacing && args) {
        cursor.charSpacing = Number(args[0]) || 0;
      } else if (fn === this.ops.setLeading && args) {
        cursor.leading = Number(args[0]) || 0;
      } else if (fn === this.ops.setFont && args) {
        cursor.curFontSize = Number(args[1]) || cursor.curFontSize;
      } else if (fn === this.ops.setTextMatrix && args) {
        const a = Number(args[0]) || 0;
        const b = Number(args[1]) || 0;
        const c = Number(args[2]) || 0;
        const d = Number(args[3]) || 0;
        const nextX = Number(args[4]) || 0;
        const nextY = Number(args[5]) || 0;
        cursor.tmScaleX = Math.hypot(a, b) || 1;
        cursor.tmScaleY = Math.hypot(c, d) || 1;
        const effFontSize = cursor.curFontSize * cursor.tmScaleY;
        const sameLine =
          cursor.prevY !== null &&
          Math.abs(nextY - cursor.prevY) <= effFontSize * 0.35;
        const colJump =
          cursor.prevColX !== null &&
          ((!sameLine &&
            (Math.abs(nextX - cursor.prevColX) > 75 ||
              (cursor.prevY !== null && nextY > cursor.prevY + 30))) ||
            Math.abs(nextX - cursor.prevColX) > 220);
        const footnoteJump =
          effFontSize <= 9 && cursor.prevFontSize > 9.5 && nextY < 150;
        const tabularCellJump =
          sameLine &&
          cursor.prevEndX !== null &&
          nextX - cursor.prevEndX > effFontSize * 2.5;

        if (colJump || footnoteJump || tabularCellJump) {
          const curBlock = plan.blocks[plan.blocks.length - 1];
          if (curBlock.ops.length > 0) {
            plan.blocks.push({
              kind: footnoteJump
                ? "footnote"
                : tabularCellJump
                  ? "table-cell"
                  : "body",
              ops: [],
              classified: false,
              tokenIndexBase: plan.nextTokenIndex,
            });
          }
        }
        // PDF Tm sets both Tlm and Tm to the specified matrix.
        cursor.lineX = nextX;
        cursor.lineY = nextY;
        cursor.curX = nextX;
        cursor.curY = nextY;
        if (!sameLine) {
          cursor.prevColX = nextX;
        }
      } else if (
        (fn === this.ops.moveText || fn === this.ops.setLeadingMoveText) &&
        args
      ) {
        if (fn === this.ops.setLeadingMoveText) {
          cursor.leading = -(Number(args[1]) || 0);
        }
        // PDF Td/TD advance Tlm relative to line start (NOT prior showText end), then set Tm = Tlm.
        cursor.lineX += (Number(args[0]) || 0) * cursor.tmScaleX;
        cursor.lineY += (Number(args[1]) || 0) * cursor.tmScaleY;
        cursor.curX = cursor.lineX;
        cursor.curY = cursor.lineY;
      } else if (fn === this.ops.nextLine) {
        // PDF T* advances Tlm by (0, -leading), then sets Tm = Tlm.
        cursor.lineY -= (cursor.leading || cursor.curFontSize * 1.2) * cursor.tmScaleY;
        cursor.curX = cursor.lineX;
        cursor.curY = cursor.lineY;
      } else if (fn === this.ops.showText && args && Array.isArray(args[0])) {
        const glyphs = args[0] as unknown[];
        const effThreshold = resolveOpSpaceThreshold(
          glyphs,
          this.spaceThreshold,
          this.tjThresholdMode,
        );
        const extracted = extractShowTextTokens(glyphs, effThreshold);
        const effFontSize = cursor.curFontSize * cursor.tmScaleY;
        const sameLine =
          cursor.prevY !== null &&
          Math.abs(cursor.curY - cursor.prevY) <= effFontSize * 0.35;
        const visualGap =
          sameLine && cursor.prevEndX !== null
            ? cursor.curX - cursor.prevEndX
            : null;

        plan.blocks[plan.blocks.length - 1].ops.push({
          opIdx,
          x: cursor.curX,
          y: cursor.curY,
          fontSize: effFontSize,
          sameLineAsPrev: sameLine,
          visualGapFromPrev: visualGap,
          ...extracted,
        });

        cursor.prevY = cursor.curY;
        cursor.prevFontSize = effFontSize;
        const textSpaceAdvance =
          (extracted.charAdvanceUnits * cursor.curFontSize +
            extracted.glyphCount * cursor.charSpacing) *
          cursor.tmScaleX;
        // PDF Tj/TJ advance ONLY Tm (curX), leaving Tlm (lineX, lineY) untouched so
        // subsequent consecutive showText ops inherit position while Td/TD/T* remain exact.
        cursor.curX += textSpaceAdvance;
        cursor.prevEndX = cursor.curX;
      }
    }

    // In Auto mode, report extracted page text sample with logical `pageKey` and `isComplete`.
    // For incremental operatorLists (`lastChunk: false -> true`), update the SAME page's
    // sample whenever more tokens arrive or completion arrives (deduplicated/replaced downstream).
    const chunkIsComplete = operatorList.lastChunk === undefined ? true : Boolean(operatorList.lastChunk);
    if (
      context?.onPageTextSample &&
      (!plan.pageTextSampled ||
        (!plan.sampledLastChunk && (chunkIsComplete || plan.sampledTokenCount < 220)))
    ) {
      const sampleParts: string[] = [];
      let sampleTokenCount = 0;
      outerSample: for (const blk of plan.blocks) {
        for (const op of blk.ops) {
          for (const tok of op.tokens) {
            sampleParts.push(tok.text);
            sampleTokenCount++;
            if (sampleTokenCount >= 220) break outerSample;
          }
        }
      }
      const shouldEmit =
        sampleTokenCount > 0 &&
        (!plan.pageTextSampled ||
          sampleTokenCount > plan.sampledTokenCount ||
          (chunkIsComplete && !plan.sampledLastChunk));
      if (shouldEmit) {
        plan.pageTextSampled = true;
        plan.sampledTokenCount = sampleTokenCount;
        plan.sampledLastChunk = chunkIsComplete;
        const sampleRes = context.onPageTextSample(
          sampleParts.join(" ").normalize("NFC"),
          { pageKey: context.pageKey, isComplete: chunkIsComplete },
        );
        if (sampleRes) {
          targetLang = sampleRes.effectiveLanguage;
          if (typeof sampleRes.germanReady === "boolean") {
            targetGermanReady = sampleRes.germanReady;
          }
          plan.language = targetLang;
          plan.germanReady = targetGermanReady;
        }
      }
    }

    // Native passthrough when language is off, unsupported, or German model is not yet ready
    const shouldClassify =
      targetLang === "en" ||
      (targetLang === "de" &&
        targetGermanReady &&
        typeof context?.germanClassifier === "function");

    if (shouldClassify) {
      // Classify ONLY dirty/new blocks starting from dirtyStartBlockIdx
      for (let bi = dirtyStartBlockIdx; bi < plan.blocks.length; bi++) {
        const block = plan.blocks[bi];
        if (block.classified || block.ops.length === 0) {
          continue;
        }
        block.tokenIndexBase = plan.nextTokenIndex;
        this.classifyBlock(block, plan, operatorList, targetLang, context?.germanClassifier ?? null);
        block.classified = true;
      }
    }

    plan.scannedLen = len;
    plan.lastChunk = Boolean(operatorList.lastChunk);
    plan.language = targetLang;
    plan.germanReady = targetGermanReady;
    plan.germanModelVersion = targetModelVer;
    plan.blockCount = plan.blocks.filter((b) => b.ops.length > 0).length;
    return plan;
  }

  private classifyBlock(
    block: LayoutBlock,
    plan: PageTextPlan,
    operatorList: PdfJsOperatorListLike,
    language: "en" | "de" | "unsupported" | "off",
    germanClassifier:
      | ((sentence: string) => ReadonlyArray<GermanSentenceTokenLike>)
      | null,
  ): void {
    const logicalTokens: Array<{
      tokenIndex: number;
      text: string;
      spans: Array<{
        opIdx: number;
        glyphIndices: number[];
        stripTrailingHyphen?: boolean;
      }>;
    }> = [];

    for (let oi = 0; oi < block.ops.length; oi++) {
      const op = block.ops[oi];
      const prevOp = oi > 0 ? block.ops[oi - 1] : null;

      for (let wi = 0; wi < op.tokens.length; wi++) {
        const w = op.tokens[wi];
        const prevTok = logicalTokens[logicalTokens.length - 1];

        const isSameLineWordStitch =
          wi === 0 &&
          prevOp !== null &&
          op.sameLineAsPrev &&
          !prevOp.endsWithSpace &&
          !op.startsWithSpace &&
          op.visualGapFromPrev !== null &&
          op.x > prevOp.x &&
          op.visualGapFromPrev >= op.fontSize * SAME_WORD_STITCH_MIN_EM &&
          op.visualGapFromPrev <= op.fontSize * SAME_WORD_STITCH_MAX_EM &&
          prevTok !== undefined &&
          /[\p{L}\p{M}\p{Nd}-]$/u.test(prevTok.text) &&
          /^[\p{L}\p{M}\p{Nd}]/u.test(w.text);

        const isCrossLineHyphen =
          wi === 0 &&
          prevOp !== null &&
          !op.sameLineAsPrev &&
          prevTok !== undefined &&
          prevTok.text.endsWith("-") &&
          prevTok.text.length > 1 &&
          /^[\p{L}\p{M}]/u.test(w.text);

        if (isSameLineWordStitch && prevTok) {
          prevTok.text = prevTok.text + w.text;
          prevTok.spans.push({ opIdx: op.opIdx, glyphIndices: w.glyphIndices });
        } else if (isCrossLineHyphen && prevTok) {
          const hyphenAction = resolveCrossLineHyphenAction(
            prevTok.text,
            w.text,
            language,
          );
          if (hyphenAction === "separate") {
            logicalTokens.push({
              tokenIndex: plan.nextTokenIndex++,
              text: w.text,
              spans: [{ opIdx: op.opIdx, glyphIndices: w.glyphIndices }],
            });
          } else {
            const keepHyphen = hyphenAction === "preserve";
            if (!keepHyphen && prevTok.spans.length > 0) {
              prevTok.spans[prevTok.spans.length - 1].stripTrailingHyphen = true;
            }
            prevTok.text = keepHyphen
              ? prevTok.text + w.text
              : prevTok.text.slice(0, -1) + w.text;
            prevTok.spans.push({ opIdx: op.opIdx, glyphIndices: w.glyphIndices });
          }
        } else {
          logicalTokens.push({
            tokenIndex: plan.nextTokenIndex++,
            text: w.text,
            spans: [{ opIdx: op.opIdx, glyphIndices: w.glyphIndices }],
          });
        }
      }
    }

    if (logicalTokens.length === 0) {
      return;
    }

    // Split large layout blocks into sentence-sized chunks (max 45 tokens or terminal `.`/`?`/`!`)
    // so sentence caches operate at true sentence granularity and no single odd token can
    // perturb a whole page.
    const chunks: Array<typeof logicalTokens> = [];
    let currentChunk: typeof logicalTokens = [];
    for (let i = 0; i < logicalTokens.length; i++) {
      const tok = logicalTokens[i];
      currentChunk.push(tok);
      const isTerminalPunct =
        (tok.text === "." || tok.text === "?" || tok.text === "!" ||
          tok.text === "。" || tok.text === "？" || tok.text === "！") &&
        currentChunk.length >= 4;
      if (isTerminalPunct || currentChunk.length >= 45) {
        chunks.push(currentChunk);
        currentChunk = [];
      }
    }
    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
    }

    const assignEntry = (opIdx: number, gi: number, entry: PlannedGlyphEntry) => {
      let opMap = plan.opGlyphMaps.get(opIdx);
      if (!opMap) {
        opMap = new Map();
        plan.opGlyphMaps.set(opIdx, opMap);
      }
      opMap.set(gi, entry);
    };

    interface GlyphClusterItem {
      pdfTokenIndex: number;
      pdfTokenText: string;
      isSoftHyphen: boolean;
      glyphRefs: Array<{ opIdx: number; glyphIndex: number }>;
      nfcText: string;
      sentenceStart: number;
      sentenceEnd: number;
    }

    for (const chunkTokens of chunks) {
      // Build NFC-normalized sentence AND exact per-grapheme-cluster [sentenceStart, sentenceEnd)
      // so decomposed NFD combining marks (e.g. `a` + `\u0308` -> `ä`) stay atomically bound to
      // their base letter with identical color & bionic bolding, AND multi-token PDF spans map
      // each individual glyph to its own NLP token (NEVER collapsing to highest-priority POS!).
      let sentence = "";
      const clusters: GlyphClusterItem[] = [];

      for (let i = 0; i < chunkTokens.length; i++) {
        const tok = chunkTokens[i];
        if (
          i > 0 &&
          !/^[.,;?!)\]]$/.test(tok.text) &&
          chunkTokens[i - 1].text !== "("
        ) {
          sentence += " ";
        }

        // Flatten glyphs for this logical token into grapheme clusters (base + combining marks \p{M})
        const rawGlyphList: Array<{
          opIdx: number;
          glyphIndex: number;
          rawStr: string;
          isSoftHyphen: boolean;
        }> = [];
        for (const span of tok.spans) {
          const opArgs = operatorList.argsArray[span.opIdx];
          const opGlyphs =
            opArgs && Array.isArray(opArgs[0]) ? (opArgs[0] as unknown[]) : [];
          const lastIdx = span.glyphIndices.length - 1;
          for (let idx = 0; idx < span.glyphIndices.length; idx++) {
            const gi = span.glyphIndices[idx];
            const rawGlyph = opGlyphs[gi] as { unicode?: string } | number | undefined;
            const rawStr =
              rawGlyph &&
              typeof rawGlyph === "object" &&
              typeof rawGlyph.unicode === "string"
                ? rawGlyph.unicode
                : "";
            const isSoftHyphen = Boolean(
              span.stripTrailingHyphen &&
                idx === lastIdx &&
                SUBWORD_HYPHEN_CHARS.has(rawStr),
            );
            rawGlyphList.push({ opIdx: span.opIdx, glyphIndex: gi, rawStr, isSoftHyphen });
          }
        }

        for (let gIdx = 0; gIdx < rawGlyphList.length; gIdx++) {
          const cur = rawGlyphList[gIdx];
          if (cur.isSoftHyphen) {
            clusters.push({
              pdfTokenIndex: tok.tokenIndex,
              pdfTokenText: tok.text,
              isSoftHyphen: true,
              glyphRefs: [{ opIdx: cur.opIdx, glyphIndex: cur.glyphIndex }],
              nfcText: cur.rawStr,
              sentenceStart: sentence.length,
              sentenceEnd: sentence.length,
            });
            continue;
          }
          if (!cur.rawStr) {
            clusters.push({
              pdfTokenIndex: tok.tokenIndex,
              pdfTokenText: tok.text,
              isSoftHyphen: false,
              glyphRefs: [{ opIdx: cur.opIdx, glyphIndex: cur.glyphIndex }],
              nfcText: "",
              sentenceStart: sentence.length,
              sentenceEnd: sentence.length,
            });
            continue;
          }

          let combinedRaw = cur.rawStr;
          const refs: Array<{ opIdx: number; glyphIndex: number }> = [
            { opIdx: cur.opIdx, glyphIndex: cur.glyphIndex },
          ];
          // Attach any immediately following Unicode combining mark glyphs (\p{M}) to this base glyph
          while (
            gIdx + 1 < rawGlyphList.length &&
            !rawGlyphList[gIdx + 1].isSoftHyphen &&
            rawGlyphList[gIdx + 1].rawStr.length > 0 &&
            /^\p{M}+$/u.test(rawGlyphList[gIdx + 1].rawStr)
          ) {
            gIdx++;
            const mark = rawGlyphList[gIdx];
            combinedRaw += mark.rawStr;
            refs.push({ opIdx: mark.opIdx, glyphIndex: mark.glyphIndex });
          }

          const nfcExpanded = expandLigaturesForText(combinedRaw.normalize("NFC"));
          const start = sentence.length;
          sentence += nfcExpanded;
          const end = sentence.length;
          clusters.push({
            pdfTokenIndex: tok.tokenIndex,
            pdfTokenText: tok.text,
            isSoftHyphen: false,
            glyphRefs: refs,
            nfcText: nfcExpanded,
            sentenceStart: start,
            sentenceEnd: end,
          });
        }
      }

      // Fast path: skip NLP entirely for pure numeric / table / symbol chunks
      if (isPureNumericOrSymbolText(sentence)) {
        this.stats.pureNumericBlocksSkipped++;
        for (const c of clusters) {
          const label: PosLabel = /^[,;.?!，；。？！]$/.test(c.nfcText)
            ? "punctuation"
            : "other";
          for (const ref of c.glyphRefs) {
            assignEntry(ref.opIdx, ref.glyphIndex, {
              tokenIndex: c.pdfTokenIndex,
              text: c.pdfTokenText,
              label,
            });
          }
        }
        continue;
      }

      this.stats.blocksClassified++;

      const classified: Array<{ start: number; end: number; label: PosLabel; text: string }> =
        language === "de" && germanClassifier
          ? germanClassifier(sentence).map((t) => ({
              start: t.start,
              end: t.end,
              label: t.visualCategory,
              text: t.text,
            }))
          : classifySentenceTokens(sentence, this.sentenceCache).map((t) => ({
              start: t.start,
              end: t.end,
              label: t.label,
              text: t.text,
            }));

      const nlpTokenBase = plan.nextTokenIndex;
      plan.nextTokenIndex += classified.length;

      // Map EVERY grapheme cluster strictly to its own overlapping NLP token (O(N), drift-proof,
      // zero string-search guessing, zero highest-priority collapse across multiple NLP tokens!).
      interface SubwordClusterRef {
        glyphRefs: Array<{ opIdx: number; glyphIndex: number }>;
        charStart: number;
        charEnd: number;
      }
      interface OwnerSubword {
        tokenIndex: number;
        tokenText: string;
        label: PosLabel;
        text: string;
        length: number;
        refs: SubwordClusterRef[];
      }

      const subwords: OwnerSubword[] = [];
      let curOwnerKey: string | null = null;
      let curTokenIndex = -1;
      let curTokenText = "";
      let curLabel: PosLabel = "other";
      let curText = "";
      let curLen = 0;
      let curRefs: SubwordClusterRef[] = [];

      const flushSubword = () => {
        if (curRefs.length > 0) {
          subwords.push({
            tokenIndex: curTokenIndex,
            tokenText: curTokenText,
            label: curLabel,
            text: curText,
            length: curLen,
            refs: curRefs,
          });
        }
        curOwnerKey = null;
        curTokenIndex = -1;
        curTokenText = "";
        curLabel = "other";
        curText = "";
        curLen = 0;
        curRefs = [];
      };

      let ci = 0;
      for (const c of clusters) {
        if (c.isSoftHyphen) {
          // Cross-line soft typesetting hyphen: stays neutral and does NOT break the surrounding
          // logical word's unified subword bionic bolding!
          for (const ref of c.glyphRefs) {
            assignEntry(ref.opIdx, ref.glyphIndex, {
              tokenIndex: curTokenIndex >= 0 ? curTokenIndex : c.pdfTokenIndex,
              text: curTokenText || c.pdfTokenText,
              label: "other",
            });
          }
          continue;
        }

        if (!c.nfcText) {
          for (const ref of c.glyphRefs) {
            assignEntry(ref.opIdx, ref.glyphIndex, {
              tokenIndex: c.pdfTokenIndex,
              text: c.pdfTokenText,
              label: "other",
            });
          }
          continue;
        }

        while (ci < classified.length && classified[ci].end <= c.sentenceStart) {
          ci++;
        }

        // Find the single NLP token with maximum positive character overlap with [c.sentenceStart, c.sentenceEnd)
        let bestIdx = -1;
        let bestOverlap = 0;
        for (let probe = ci; probe < classified.length && classified[probe].start < c.sentenceEnd; probe++) {
          const ov =
            Math.min(classified[probe].end, c.sentenceEnd) -
            Math.max(classified[probe].start, c.sentenceStart);
          if (ov > bestOverlap) {
            bestOverlap = ov;
            bestIdx = probe;
          }
        }

        const ownerTokenIndex =
          bestIdx >= 0 ? nlpTokenBase + bestIdx : c.pdfTokenIndex;
        const ownerTokenText =
          bestIdx >= 0 ? classified[bestIdx].text : c.pdfTokenText;
        const ownerLabel: PosLabel =
          bestIdx >= 0 ? classified[bestIdx].label : "other";
        const ownerKey =
          bestIdx >= 0 ? `nlp:${ownerTokenIndex}` : `pdf:${c.pdfTokenIndex}`;

        // Hyphen, whitespace, punctuation, or symbol acts as a subword boundary
        if (
          ownerLabel === "punctuation" ||
          SUBWORD_HYPHEN_CHARS.has(c.nfcText) ||
          SUBWORD_SEPARATOR_RE.test(c.nfcText)
        ) {
          flushSubword();
          for (const ref of c.glyphRefs) {
            assignEntry(ref.opIdx, ref.glyphIndex, {
              tokenIndex: ownerTokenIndex,
              text: ownerTokenText,
              label: ownerLabel,
            });
          }
          continue;
        }

        // Distinct NLP tokens NEVER merge into one subword even when inside one PDF span!
        if (curOwnerKey !== null && curOwnerKey !== ownerKey) {
          flushSubword();
        }

        if (curOwnerKey === null) {
          curOwnerKey = ownerKey;
          curTokenIndex = ownerTokenIndex;
          curTokenText = ownerTokenText;
          curLabel = ownerLabel;
        }

        const charLen = Array.from(c.nfcText).length;
        curRefs.push({
          glyphRefs: c.glyphRefs,
          charStart: curLen,
          charEnd: curLen + charLen,
        });
        curText += c.nfcText;
        curLen += charLen;
      }
      flushSubword();

      for (const sw of subwords) {
        for (const refGroup of sw.refs) {
          for (const ref of refGroup.glyphRefs) {
            assignEntry(ref.opIdx, ref.glyphIndex, {
              tokenIndex: sw.tokenIndex,
              text: sw.tokenText,
              label: sw.label,
              boldWordText: sw.text,
              boldWordLength: sw.length,
              glyphCharStart: refGroup.charStart,
              glyphCharEnd: refGroup.charEnd,
            });
          }
        }
      }
    }
  }
}
