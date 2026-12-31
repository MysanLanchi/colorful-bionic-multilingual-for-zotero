import type { SegmentDrawItem } from "./showTextPatch";
import type { PosLabel } from "../utils/nlp";

export interface PlannedGlyphLookupEntry {
  tokenIndex: number;
  text: string;
  label: PosLabel;
  /**
   * Optional full-subword metadata emitted by B1 `PageTextPlanner` so words split
   * across multiple `showText` operations compute identical bionic bold boundaries
   * from the complete logical subword while honoring dynamic `parsingOffset`.
   */
  boldWordText?: string;
  boldWordLength?: number;
  glyphCharStart?: number;
  glyphCharEnd?: number;
}

export interface PdfTextClassifier {
  isVerb: (word: string) => boolean;
  isNoun: (word: string) => boolean;
  isConjunction: (word: string) => boolean;
  isAdjective?: (word: string) => boolean;
  isAdverb?: (word: string) => boolean;
}

export interface ComputeBionicGlyphsOptions {
  parsingOffset?: number;
  /**
   * Explicit bionic bolding ratio in `[0, 1]` (`0%`–`100%`).
   * When provided, takes precedence over `parsingOffset` (ZERO double adjustment).
   * Explicit `0` returns `0` bold chars (color-only mode).
   */
  bionicRatio?: number;
  /**
   * PDF TJ kerning adjustments strictly smaller than this negative threshold
   * act as implicit word boundaries (spaces). Adjustments in
   * `[spaceKerningThreshold, +Infinity)` are treated as intraword kerning and
   * NEVER split words or inflate word length.
   */
  spaceKerningThreshold?: number;
}

export const DEFAULT_SPACE_KERNING_THRESHOLD = -100;

export const LIGHT_PUNCTUATION_CHARS = [",", ";", "，", "；", "、"];
export const HEAVY_PUNCTUATION_CHARS = [".", "?", "!", "。", "？", "！"];
export const ALL_PUNCTUATION_CHARS = [
  ...LIGHT_PUNCTUATION_CHARS,
  ...HEAVY_PUNCTUATION_CHARS,
];

const HYPHEN_CHARS = new Set(["-", "\u00AD", "\u2010", "\u2011", "\u2013", "\u2014"]);
const CONVERTIBLE_WORD_REGEX = /(\p{L}|\p{Nd})*\p{L}(\p{L}|\p{Nd})*/u;
const NON_VOWELS_REGEX = /[^aeiou]/gi;

// Common Unicode presentation-form ligatures mapped strictly for character-length counting
// (input glyph objects are NEVER mutated or reordered).
const LIGATURE_EXPANSIONS: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
  "\u00C6": "AE",
  "\u00E6": "ae",
  "\u0152": "OE",
  "\u0153": "oe",
  "\u0132": "IJ",
  "\u0133": "ij",
};

/**
 * Expand presentation-form ligatures ONLY for logical word-length / NLP text inspection.
 */
export function expandLigaturesForText(input: string): string {
  if (!input) return "";
  let out = "";
  for (const ch of input) {
    out += LIGATURE_EXPANSIONS[ch] ?? ch;
  }
  return out;
}

/**
 * Count logical Unicode characters in a glyph string (expanding ligatures).
 */
export function logicalGlyphCharLength(str: string): number {
  return Array.from(expandLigaturesForText(str)).length;
}

/**
 * Safely normalize `#RGB` or `#RRGGBB` hex colors. Returns `fallback` for invalid inputs.
 */
export function normalizeHexColor(color: unknown, fallback = "#000000"): string {
  if (typeof color !== "string") {
    return fallback;
  }
  const trimmed = color.trim();
  const shortMatch = trimmed.match(/^#([0-9a-fA-F]{3})$/);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const fullMatch = trimmed.match(/^#([0-9a-fA-F]{6})$/);
  if (fullMatch) {
    return `#${fullMatch[1].toUpperCase()}`;
  }
  return fallback;
}

export function lightenColor(color: unknown, amount: number, fallback = "#FF00FF"): string {
  const safeHex = normalizeHexColor(color, "");
  if (!safeHex) {
    return normalizeHexColor(fallback, "#000000");
  }
  const clamped = Number.isFinite(amount) ? Math.min(Math.max(amount, 0), 1) : 0;
  const r = parseInt(safeHex.slice(1, 3), 16);
  const g = parseInt(safeHex.slice(3, 5), 16);
  const b = parseInt(safeHex.slice(5, 7), 16);

  const newR = Math.min(Math.round(r + (255 - r) * clamped), 255);
  const newG = Math.min(Math.round(g + (255 - g) * clamped), 255);
  const newB = Math.min(Math.round(b + (255 - b) * clamped), 255);

  return `#${newR.toString(16).padStart(2, "0")}${newG.toString(16).padStart(2, "0")}${newB.toString(16).padStart(2, "0")}`.toUpperCase();
}

export function darkenColor(color: unknown, amount: number, fallback = "#FF00FF"): string {
  const safeHex = normalizeHexColor(color, "");
  if (!safeHex) {
    return normalizeHexColor(fallback, "#000000");
  }
  const clamped = Number.isFinite(amount) ? Math.min(Math.max(amount, 0), 1) : 0;
  const r = parseInt(safeHex.slice(1, 3), 16);
  const g = parseInt(safeHex.slice(3, 5), 16);
  const b = parseInt(safeHex.slice(5, 7), 16);

  const newR = Math.max(Math.round(r * (1 - clamped)), 0);
  const newG = Math.max(Math.round(g * (1 - clamped)), 0);
  const newB = Math.max(Math.round(b * (1 - clamped)), 0);

  return `#${newR.toString(16).padStart(2, "0")}${newG.toString(16).padStart(2, "0")}${newB.toString(16).padStart(2, "0")}`.toUpperCase();
}

/**
 * Safely compute enlarged bold font string for emphasized punctuation,
 * preserving decimal font sizes and avoiding duplicate/invalid CSS weights.
 */
export function computePunctuationBoldFont(savedFont: string, maxPx = 72): string {
  const source = typeof savedFont === "string" && savedFont.trim() ? savedFont.trim() : "normal 400 12px sans-serif";
  const tokens = source.split(/\s+/);
  const sizeIdx = tokens.findIndex((t) => /(\d+(?:\.\d+)?)px/.test(t));
  if (sizeIdx === -1) {
    return `900 24px ${source}`;
  }
  const sizeMatch = tokens[sizeIdx].match(/(\d+(?:\.\d+)?)px/);
  const rawSize = sizeMatch ? parseFloat(sizeMatch[1]) : 12;
  const fontSize = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 12;
  const enlargedSize = Number(Math.min(Math.max(fontSize * 2, fontSize), maxPx).toFixed(2));
  const updatedSizeToken = tokens[sizeIdx].replace(/(\d+(?:\.\d+)?)px/, `${enlargedSize}px`);

  // Inspect ONLY prefix tokens before `<size>px` so font family names containing
  // words like "Bold" or "Normal" are never corrupted.
  const prefix = tokens.slice(0, sizeIdx);
  const suffix = tokens.slice(sizeIdx + 1);
  const styleToken = prefix.find((t) => /^(italic|oblique)$/i.test(t)) ?? (prefix.some((t) => /^normal$/i.test(t)) ? "normal" : "");
  return [styleToken, "900", updatedSizeToken, ...suffix].filter(Boolean).join(" ");
}

/**
 * Compute bionic bold prefix character count for a complete logical word/subword.
 * Single source of truth shared by `computeBionicGlyphsPure` (Option A) and
 * `computeBionicGlyphsFromPlan` (B1 cross-`showText` full-token bolding).
 *
 * When `bionicRatio` (`0..1`) is explicitly provided, it strictly governs the bold
 * prefix count and `parsingOffset` is IGNORED to avoid double adjustment.
 */
export function computeTargetBoldChars(
  word: string,
  wordLength: number,
  parsingOffset = 0,
  bionicRatio?: number,
): number {
  if (typeof bionicRatio === "number" && Number.isFinite(bionicRatio)) {
    const clamped = Math.max(0, Math.min(1, bionicRatio));
    if (clamped === 0 || wordLength <= 0) {
      return 0;
    }
    if (clamped >= 1) {
      return wordLength;
    }
    let target = Math.ceil(wordLength * clamped);
    if (clamped === 0.5 && wordLength >= 4 && target > 6) {
      const nonVowels = word.matchAll(NON_VOWELS_REGEX);
      const closestMatch = Array.from(nonVowels).sort(
        (a, b) =>
          Math.abs(a.index! - target) - Math.abs(b.index! - target),
      )[0];
      if (closestMatch && Math.abs(closestMatch.index! - target) < 2) {
        target = closestMatch.index! + 1;
      }
    }
    return Math.max(1, Math.min(target, wordLength));
  }

  const safeOffset = Number.isFinite(parsingOffset) ? parsingOffset : 0;
  let targetBoldChars = 1;
  if (wordLength >= 4) {
    targetBoldChars = Math.ceil(wordLength / 2);
    if (targetBoldChars > 6) {
      const nonVowels = word.matchAll(NON_VOWELS_REGEX);
      const closestMatch = Array.from(nonVowels).sort(
        (a, b) =>
          Math.abs(a.index! - targetBoldChars) -
          Math.abs(b.index! - targetBoldChars),
      )[0];
      if (closestMatch && Math.abs(closestMatch.index! - targetBoldChars) < 2) {
        targetBoldChars = closestMatch.index! + 1;
      }
    }
  }
  return Math.max(Math.min(targetBoldChars + safeOffset, wordLength), 1);
}

function makeNeutralSegment<TGlyph>(glyphs: TGlyph[]): SegmentDrawItem<TGlyph> {
  return {
    glyphs,
    isBold: false,
    isHighlightedVerb: false,
    isHighlightedNoun: false,
    isHighlightedConjunction: false,
    isPunctuation: false,
    isLightPunctuation: false,
    isHeavyPunctuation: false,
  };
}

/**
 * Split PDF.js glyph arrays into bionic/POS segments while strictly preserving:
 * - exact input glyph & numeric TJ kerning order (no dropped or duplicated elements)
 * - intraword TJ kerning excluded from `wordLength` & split indices
 * - multi-char ligature glyphs kept atomic (never torn mid-glyph)
 * - hyphens/dashes acting as compound subword separators
 * - pure numbers, citations punctuation, math/currency symbols kept neutral
 */
export function computeBionicGlyphsPure<TGlyph extends number | { unicode?: string }>(
  glyphs: TGlyph[],
  classifier: PdfTextClassifier,
  options: ComputeBionicGlyphsOptions = {},
): SegmentDrawItem<TGlyph>[] {
  const parsingOffset = Number.isFinite(options.parsingOffset) ? options.parsingOffset! : 0;
  const spaceThreshold = Number.isFinite(options.spaceKerningThreshold)
    ? options.spaceKerningThreshold!
    : DEFAULT_SPACE_KERNING_THRESHOLD;

  const segments: SegmentDrawItem<TGlyph>[] = [];
  let currentWord = "";
  let currentWordGlyphs: TGlyph[] = [];
  // Tracks cumulative logical character count at the END of each glyph entry
  let charBoundaries: Array<{ glyphIndex: number; endCharCount: number }> = [];
  let currentCharCount = 0;

  const flushWord = () => {
    if (currentWordGlyphs.length === 0) {
      return;
    }

    if (!currentWord || !CONVERTIBLE_WORD_REGEX.test(currentWord)) {
      segments.push(makeNeutralSegment(currentWordGlyphs));
      currentWord = "";
      currentWordGlyphs = [];
      charBoundaries = [];
      currentCharCount = 0;
      return;
    }

    const isConj = classifier.isConjunction(currentWord);
    const isVerb = !isConj && classifier.isVerb(currentWord);
    const isNoun = !isConj && !isVerb && classifier.isNoun(currentWord);
    const isAdj = !isConj && !isVerb && !isNoun && Boolean(classifier.isAdjective?.(currentWord));
    const isAdv = !isConj && !isVerb && !isNoun && !isAdj && Boolean(classifier.isAdverb?.(currentWord));

    const wordLength = currentCharCount;
    const targetBoldChars = computeTargetBoldChars(
      currentWord,
      wordLength,
      parsingOffset,
      options.bionicRatio,
    );

    if (targetBoldChars <= 0) {
      segments.push({
        glyphs: currentWordGlyphs,
        isBold: false,
        isHighlightedVerb: isVerb,
        isHighlightedNoun: isNoun,
        isHighlightedConjunction: isConj,
        isHighlightedAdjective: isAdj,
        isHighlightedAdverb: isAdv,
        isPunctuation: false,
        isLightPunctuation: false,
        isHeavyPunctuation: false,
      });
      currentWord = "";
      currentWordGlyphs = [];
      charBoundaries = [];
      currentCharCount = 0;
      return;
    }

    // Map logical character split target onto a WHOLE glyph index boundary
    // so intraword TJ kerning stays attached and ligature glyphs are never split.
    let splitGlyphIdx = currentWordGlyphs.length;
    for (const boundary of charBoundaries) {
      if (boundary.endCharCount >= targetBoldChars) {
        splitGlyphIdx = boundary.glyphIndex + 1;
        break;
      }
    }

    // Keep any immediately following intraword kerning numbers with the bold prefix
    // so total horizontal advance remains identical and kerning pair stays intact.
    while (
      splitGlyphIdx < currentWordGlyphs.length &&
      typeof currentWordGlyphs[splitGlyphIdx] === "number"
    ) {
      splitGlyphIdx++;
    }

    segments.push({
      glyphs: currentWordGlyphs.slice(0, splitGlyphIdx),
      isBold: true,
      isHighlightedVerb: isVerb,
      isHighlightedNoun: isNoun,
      isHighlightedConjunction: isConj,
      isHighlightedAdjective: isAdj,
      isHighlightedAdverb: isAdv,
      isPunctuation: false,
      isLightPunctuation: false,
      isHeavyPunctuation: false,
    });

    if (splitGlyphIdx < currentWordGlyphs.length) {
      segments.push({
        glyphs: currentWordGlyphs.slice(splitGlyphIdx),
        isBold: false,
        isHighlightedVerb: isVerb,
        isHighlightedNoun: isNoun,
        isHighlightedConjunction: isConj,
        isHighlightedAdjective: isAdj,
        isHighlightedAdverb: isAdv,
        isPunctuation: false,
        isLightPunctuation: false,
        isHeavyPunctuation: false,
      });
    }

    currentWord = "";
    currentWordGlyphs = [];
    charBoundaries = [];
    currentCharCount = 0;
  };

  for (let i = 0; i < glyphs.length; i++) {
    const glyph = glyphs[i];

    // Numeric TJ kerning adjustment
    if (typeof glyph === "number") {
      if (glyph < spaceThreshold) {
        // Large negative adjustment acts as an implicit word boundary (space)
        flushWord();
        segments.push(makeNeutralSegment([glyph]));
      } else if (currentWordGlyphs.length > 0) {
        // Intraword kerning: keep with word, DO NOT count toward wordLength!
        currentWordGlyphs.push(glyph);
      } else {
        // Leading kerning outside a word: preserve neutrally
        segments.push(makeNeutralSegment([glyph]));
      }
      continue;
    }

    const rawStr = glyph?.unicode ?? "";
    if (!rawStr) {
      if (currentWordGlyphs.length > 0) {
        currentWordGlyphs.push(glyph);
      } else {
        segments.push(makeNeutralSegment([glyph]));
      }
      continue;
    }

    // Highlightable sentence punctuation (comma, semicolon, period, question, exclamation)
    if (ALL_PUNCTUATION_CHARS.includes(rawStr)) {
      flushWord();
      segments.push({
        glyphs: [glyph],
        isBold: false,
        isHighlightedVerb: false,
        isHighlightedNoun: false,
        isHighlightedConjunction: false,
        isPunctuation: true,
        isLightPunctuation: LIGHT_PUNCTUATION_CHARS.includes(rawStr),
        isHeavyPunctuation: HEAVY_PUNCTUATION_CHARS.includes(rawStr),
      });
      continue;
    }

    // Whitespace, hyphens/dashes, other punctuation, math/currency/symbol glyphs act as clean separators
    if (
      HYPHEN_CHARS.has(rawStr) ||
      /^\s+$/u.test(rawStr) ||
      /^[\p{P}\p{Sm}\p{Sc}\p{Sk}\p{So}]+$/u.test(rawStr)
    ) {
      flushWord();
      segments.push(makeNeutralSegment([glyph]));
      continue;
    }

    // Normal word glyph (including multi-char ligatures like "fi" / "ﬁ" / "ﬃ")
    const expanded = expandLigaturesForText(rawStr);
    const charLen = Array.from(expanded).length;
    currentWord += expanded;
    currentWordGlyphs.push(glyph);
    currentCharCount += charLen;
    charBoundaries.push({
      glyphIndex: currentWordGlyphs.length - 1,
      endCharCount: currentCharCount,
    });
  }

  flushWord();
  return segments;
}

/**
 * Build bionic/POS draw segments directly from B1 `PageTextPlanner`'s per-glyph plan.
 * Strictly preserves 100% of original input glyph objects and TJ kerning numbers in exact order,
 * while applying sentence-level POS labels (verb/noun/conjunction/punctuation) with ZERO NLP calls.
 * When `boldWordText`/`boldWordLength`/`glyphCharStart` metadata is present, bionic bolding
 * boundaries are computed from the FULL logical subword so words split across multiple `showText`
 * operations produce identical bolding while honoring dynamic `parsingOffset`.
 */
export function computeBionicGlyphsFromPlan<TGlyph extends number | { unicode?: string }>(
  glyphs: TGlyph[],
  opGlyphMap: Map<number, PlannedGlyphLookupEntry>,
  options: ComputeBionicGlyphsOptions = {},
): SegmentDrawItem<TGlyph>[] {
  const parsingOffset = Number.isFinite(options.parsingOffset) ? options.parsingOffset! : 0;
  const spaceThreshold = Number.isFinite(options.spaceKerningThreshold)
    ? options.spaceKerningThreshold!
    : DEFAULT_SPACE_KERNING_THRESHOLD;

  const segments: SegmentDrawItem<TGlyph>[] = [];
  let currentWord = "";
  let currentWordGlyphs: TGlyph[] = [];
  let currentLabel: PosLabel = "other";
  let currentTokenIndex: number | null = null;
  let currentPlannedBold: boolean | null = null;
  let currentPlannedConvertible = false;
  let charBoundaries: Array<{ glyphIndex: number; endCharCount: number }> = [];
  let currentCharCount = 0;

  const resetCurrent = () => {
    currentWord = "";
    currentWordGlyphs = [];
    currentLabel = "other";
    currentTokenIndex = null;
    currentPlannedBold = null;
    currentPlannedConvertible = false;
    charBoundaries = [];
    currentCharCount = 0;
  };

  const makeLabelSegment = (
    segGlyphs: TGlyph[],
    isBold: boolean,
    label: PosLabel,
  ): SegmentDrawItem<TGlyph> => ({
    glyphs: segGlyphs,
    isBold,
    isHighlightedVerb: label === "verb",
    isHighlightedNoun: label === "noun",
    isHighlightedConjunction: label === "conjunction",
    isHighlightedAdjective: label === "adjective",
    isHighlightedAdverb: label === "adverb",
    isPunctuation: false,
    isLightPunctuation: false,
    isHeavyPunctuation: false,
  });

  const flushWord = () => {
    if (currentWordGlyphs.length === 0) {
      return;
    }

    if (currentPlannedBold !== null) {
      if (!currentPlannedConvertible) {
        segments.push(makeNeutralSegment(currentWordGlyphs));
      } else {
        segments.push(
          makeLabelSegment(currentWordGlyphs, currentPlannedBold, currentLabel),
        );
      }
      resetCurrent();
      return;
    }

    if (!currentWord || !CONVERTIBLE_WORD_REGEX.test(currentWord)) {
      segments.push(makeNeutralSegment(currentWordGlyphs));
      resetCurrent();
      return;
    }

    const targetBoldChars = computeTargetBoldChars(
      currentWord,
      currentCharCount,
      parsingOffset,
      options.bionicRatio,
    );

    if (targetBoldChars <= 0) {
      segments.push(makeLabelSegment(currentWordGlyphs, false, currentLabel));
      resetCurrent();
      return;
    }

    let splitGlyphIdx = currentWordGlyphs.length;
    for (const boundary of charBoundaries) {
      if (boundary.endCharCount >= targetBoldChars) {
        splitGlyphIdx = boundary.glyphIndex + 1;
        break;
      }
    }

    while (
      splitGlyphIdx < currentWordGlyphs.length &&
      typeof currentWordGlyphs[splitGlyphIdx] === "number"
    ) {
      splitGlyphIdx++;
    }

    segments.push(
      makeLabelSegment(
        currentWordGlyphs.slice(0, splitGlyphIdx),
        true,
        currentLabel,
      ),
    );

    if (splitGlyphIdx < currentWordGlyphs.length) {
      segments.push(
        makeLabelSegment(
          currentWordGlyphs.slice(splitGlyphIdx),
          false,
          currentLabel,
        ),
      );
    }

    resetCurrent();
  };

  for (let i = 0; i < glyphs.length; i++) {
    const glyph = glyphs[i];

    if (typeof glyph === "number") {
      if (glyph < spaceThreshold) {
        flushWord();
        segments.push(makeNeutralSegment([glyph]));
      } else if (currentWordGlyphs.length > 0) {
        currentWordGlyphs.push(glyph);
      } else {
        segments.push(makeNeutralSegment([glyph]));
      }
      continue;
    }

    const rawStr = glyph?.unicode ?? "";
    if (!rawStr) {
      if (currentWordGlyphs.length > 0) {
        currentWordGlyphs.push(glyph);
      } else {
        segments.push(makeNeutralSegment([glyph]));
      }
      continue;
    }

    if (ALL_PUNCTUATION_CHARS.includes(rawStr)) {
      flushWord();
      segments.push({
        glyphs: [glyph],
        isBold: false,
        isHighlightedVerb: false,
        isHighlightedNoun: false,
        isHighlightedConjunction: false,
        isPunctuation: true,
        isLightPunctuation: LIGHT_PUNCTUATION_CHARS.includes(rawStr),
        isHeavyPunctuation: HEAVY_PUNCTUATION_CHARS.includes(rawStr),
      });
      continue;
    }

    if (
      HYPHEN_CHARS.has(rawStr) ||
      /^\s+$/u.test(rawStr) ||
      /^[\p{P}\p{Sm}\p{Sc}\p{Sk}\p{So}]+$/u.test(rawStr)
    ) {
      flushWord();
      segments.push(makeNeutralSegment([glyph]));
      continue;
    }

    const planned = opGlyphMap.get(i);
    const hasPlannedSubword = Boolean(
      planned &&
        typeof planned.boldWordText === "string" &&
        typeof planned.boldWordLength === "number" &&
        planned.boldWordLength > 0 &&
        typeof planned.glyphCharStart === "number",
    );

    if (hasPlannedSubword && planned) {
      const convertible = CONVERTIBLE_WORD_REGEX.test(planned.boldWordText!);
      const targetBoldChars = convertible
        ? computeTargetBoldChars(
            planned.boldWordText!,
            planned.boldWordLength!,
            parsingOffset,
            options.bionicRatio,
          )
        : 0;
      const isBold =
        convertible &&
        targetBoldChars > 0 &&
        planned.glyphCharStart! < targetBoldChars;

      if (
        currentWordGlyphs.length > 0 &&
        (currentPlannedBold === null ||
          currentTokenIndex !== planned.tokenIndex ||
          currentLabel !== planned.label ||
          currentPlannedBold !== isBold ||
          currentPlannedConvertible !== convertible)
      ) {
        flushWord();
      }

      currentTokenIndex = planned.tokenIndex;
      currentLabel = planned.label;
      currentPlannedBold = isBold;
      currentPlannedConvertible = convertible;
      currentWordGlyphs.push(glyph);
      continue;
    }

    if (currentPlannedBold !== null) {
      flushWord();
    }

    if (
      planned &&
      currentTokenIndex !== null &&
      planned.tokenIndex !== currentTokenIndex
    ) {
      flushWord();
    }
    if (planned) {
      currentTokenIndex = planned.tokenIndex;
      currentLabel = planned.label;
    }

    const expanded = expandLigaturesForText(rawStr);
    const charLen = Array.from(expanded).length;
    currentWord += expanded;
    currentWordGlyphs.push(glyph);
    currentCharCount += charLen;
    charBoundaries.push({
      glyphIndex: currentWordGlyphs.length - 1,
      endCharCount: currentCharCount,
    });
  }

  flushWord();
  return segments;
}
