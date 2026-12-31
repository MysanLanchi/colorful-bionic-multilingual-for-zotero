/**
 * Phase 4C — Conservative Document-Level Language Router
 *
 * Strictly pure TypeScript (ZERO Node.js dependencies).
 *
 * Resolution priority (§2):
 *   1. Attachment-level explicit language override (`"en"` | `"de"` | `"off"`)
 *   2. Reliable Zotero bibliographic `language` metadata (read-only)
 *   3. Conservative document/page-text heuristic language detection
 *   4. Native rendering fallback (`"unsupported"`)
 *
 * Design invariants:
 *   - Heuristic scores are raw feature/hit counts and ratios, NEVER calibrated probabilities.
 *   - Document-level cumulative latch with hysteresis prevents oscillation across pages
 *     (e.g. reference pages, English abstracts in German papers, sparse tables/figures).
 *   - Never mutates Zotero bibliographic metadata.
 *   - Decoupled from ThemeRuntime and visual configuration.
 */

export type LanguageOverrideMode = "auto" | "en" | "de" | "off";
export type EffectiveLanguage = "en" | "de" | "unsupported" | "off";

export type LanguageResolutionSource =
  | "attachment-override"
  | "zotero-metadata"
  | "text-detection"
  | "text-detection-metadata-conflict"
  | "native-fallback";

export interface ParsedMetadataLanguage {
  raw: string;
  normalized: "en" | "de" | "unsupported" | null;
  reliable: boolean;
  reason:
    | "missing"
    | "matched-en"
    | "matched-de"
    | "matched-unsupported"
    | "multi-language"
    | "unrecognized";
}

/**
 * Raw heuristic feature counts (NOT calibrated probabilities).
 */
export interface TextLanguageHeuristicResult {
  detected: "en" | "de" | "unsupported" | "insufficient";
  wordCount: number;
  enStopwordHits: number;
  deStopwordHits: number;
  otherLatinStopwordHits: number;
  germanOrthographyHits: number;
  nonLatinLetterRatio: number;
  mixedLanguage: boolean;
  reason: string;
}

export interface PageLanguageSample {
  pageKey: string;
  wordCount: number;
  enStopwordHits: number;
  deStopwordHits: number;
  otherLatinStopwordHits: number;
  germanOrthographyHits: number;
  nonLatinLetters: number;
  latinLetters: number;
  isInformative: boolean;
  isComplete: boolean;
}

export interface DocumentLanguageAccumulator {
  pagesSampled: number;
  totalWords: number;
  enStopwordHits: number;
  deStopwordHits: number;
  otherLatinStopwordHits: number;
  germanOrthographyHits: number;
  nonLatinLetters: number;
  latinLetters: number;
  latchedLanguage: "en" | "de" | "unsupported" | null;
  metadataConflictLatched: "en" | "de" | "unsupported" | null;
  pageSamples: Record<string, PageLanguageSample>;
  anonSeq: number;
}

export interface LanguageResolutionResult {
  overrideMode: LanguageOverrideMode;
  effectiveLanguage: EffectiveLanguage;
  source: LanguageResolutionSource;
  metadata: ParsedMetadataLanguage;
  textHeuristic: TextLanguageHeuristicResult | null;
  metadataConflict: boolean;
  mixedLanguageDetected: boolean;
  detail: string;
}

// Strictly discriminative English function words (omitting EN/DE homographs like "in", "an", "so", "also", "war", "hat", "was", "man", "die").
const EN_STOPWORDS = new Set([
  "the", "of", "to", "and", "that", "for", "with", "are", "this", "from",
  "which", "have", "has", "were", "been", "their", "they", "we", "our",
  "not", "but", "or", "by", "as", "at", "on", "be", "is", "it", "its",
  "can", "may", "such", "these", "those", "between", "however", "moreover",
  "therefore", "through", "within", "without", "because", "although",
  "whereas", "while", "should", "would", "could", "into", "about", "than",
  "between", "during", "using", "based", "among", "both", "each", "more",
  "most", "other", "some", "when", "where", "who", "whom", "whose", "does",
  "did", "will", "shall", "must", "only", "very", "here", "there", "then",
  "furthermore", "nevertheless", "thus", "hence", "whether", "rather",
]);

// Strictly discriminative German function words & high-frequency closed-class forms.
const DE_STOPWORDS = new Set([
  "der", "die", "das", "den", "dem", "des", "und", "zu", "zur", "zum",
  "von", "vom", "mit", "für", "auf", "ist", "sind", "waren", "wird",
  "werden", "wurde", "wurden", "ein", "eine", "einer", "einem", "einen",
  "eines", "nicht", "auch", "als", "sich", "bei", "beim", "nach", "aus",
  "über", "durch", "unter", "zwischen", "jedoch", "dennoch", "obwohl",
  "weil", "dass", "während", "sowie", "gegen", "ohne", "oder", "aber",
  "kann", "können", "muss", "müssen", "diese", "dieser", "dieses",
  "diesem", "diesen", "haben", "hatte", "hatten", "wir", "sie", "es",
  "im", "am", "um", "wie", "noch", "nur", "bereits", "bzw", "zwar",
  "somit", "daher", "deshalb", "hingegen", "dabei", "damit", "dazu",
  "hierbei", "insbesondere", "allerdings", "weiterhin", "sondern",
  "beziehungsweise", "etwa", "mehr", "viele", "alle", "keine", "keinen",
  "keiner", "sehr", "seine", "seiner", "ihre", "ihrer", "ihren", "ihrem",
]);

// Discriminative closed-class words from common non-EN/non-DE Latin academic languages (FR, ES, IT, PT, NL).
const OTHER_LATIN_STOPWORDS = new Set([
  // French
  "les", "une", "dans", "pour", "avec", "sur", "est", "sont", "nous",
  "vous", "mais", "cette", "aux", "chez", "selon", "entre", "ainsi",
  "dont", "être", "avoir", "peut", "tous", "tout", "comme", "plus",
  // Spanish / Portuguese
  "los", "las", "una", "con", "por", "para", "del", "que", "como",
  "pero", "más", "sobre", "desde", "hacia", "también", "entre", "están",
  "sido", "puede", "pueden", "entre", "pelos", "pelas", "numa", "com",
  "não", "são", "uma", "dos", "das", "pelo", "pela",
  // Italian
  "gli", "della", "delle", "degli", "nel", "nella", "nelle", "sono",
  "che", "come", "anche", "questo", "questa", "questi", "queste",
  // Dutch
  "niet", "een", "het", "van", "voor", "met", "zijn", "worden", "naar",
  "maar", "deze", "door", "wordt", "hebben", "heeft", "kunnen",
]);

const KNOWN_UNSUPPORTED_META_CODES = new Set([
  "fr", "fra", "fre", "french", "français", "francais", "französisch",
  "es", "spa", "spanish", "español", "espanol", "spanisch",
  "it", "ita", "italian", "italiano", "italienisch",
  "pt", "por", "portuguese", "português", "portugues", "portugiesisch",
  "nl", "nld", "dut", "dutch", "nederlands", "niederländisch",
  "zh", "zho", "chi", "chinese", "中文", "汉语", "漢語", "chinesisch",
  "ja", "jpn", "japanese", "日本語", "japanisch",
  "ko", "kor", "korean", "한국어", "koreanisch",
  "ru", "rus", "russian", "русский", "russisch",
  "pl", "pol", "polish", "polski", "polnisch",
  "sv", "swe", "swedish", "svenska", "schwedisch",
  "da", "dan", "danish", "dansk",
  "no", "nor", "nb", "nn", "norwegian",
  "fi", "fin", "finnish", "suomi",
  "cs", "ces", "cze", "czech",
  "tr", "tur", "turkish", "türkçe",
  "ar", "ara", "arabic", "العربية",
  "he", "heb", "hebrew",
  "el", "ell", "gre", "greek",
  "la", "lat", "latin", "latein",
  "hi", "hin", "hindi",
  "uk", "ukr", "ukrainian",
]);

const EN_META_CODES = new Set(["en", "eng", "english", "englisch", "anglais"]);
const DE_META_CODES = new Set(["de", "deu", "ger", "german", "deutsch", "allemand"]);
const UNRELIABLE_META_VALUES = new Set(["", "und", "mul", "zxx", "unknown", "none", "n/a", "na", "-", "?"]);

const NON_LATIN_LETTER_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Greek}\p{Script=Devanagari}\p{Script=Thai}]/gu;
const LATIN_LETTER_RE = /\p{Script=Latin}/gu;
const WORD_TOKEN_RE = /[\p{L}\p{M}]+/gu;
const GERMAN_ORTHO_RE = /[äöüßÄÖÜẞ]/;
const GERMAN_SUFFIX_RE = /(?:ung|ungen|keit|keiten|heit|heiten|schaft|schaften|lich|liche|lichen|licher|isches|ischen|ischer)$/i;

export function isValidLanguageOverrideMode(value: unknown): value is LanguageOverrideMode {
  return value === "auto" || value === "en" || value === "de" || value === "off";
}

/**
 * Parse a Zotero bibliographic `language` field cleanly without modifying it.
 */
export function parseZoteroLanguageMetadata(rawInput: unknown): ParsedMetadataLanguage {
  const raw = typeof rawInput === "string" ? rawInput.trim() : "";
  if (!raw) {
    return { raw: "", normalized: null, reliable: false, reason: "missing" };
  }

  const lower = raw.toLowerCase();
  if (UNRELIABLE_META_VALUES.has(lower)) {
    return { raw, normalized: null, reliable: false, reason: "unrecognized" };
  }

  // Detect explicit multi-language metadata (e.g. "en; de", "de / en", "English, German")
  const parts = lower
    .split(/[;,/|&]+|\band\b|\bund\b/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length > 1) {
    const resolvedParts = new Set<string>();
    for (const p of parts) {
      const sub = parseSingleMetadataToken(p);
      if (sub) resolvedParts.add(sub);
    }
    if (resolvedParts.size === 1) {
      const only = Array.from(resolvedParts)[0] as "en" | "de" | "unsupported";
      return {
        raw,
        normalized: only,
        reliable: true,
        reason:
          only === "en"
            ? "matched-en"
            : only === "de"
              ? "matched-de"
              : "matched-unsupported",
      };
    }
    return { raw, normalized: null, reliable: false, reason: "multi-language" };
  }

  const single = parseSingleMetadataToken(lower);
  if (single === "en") {
    return { raw, normalized: "en", reliable: true, reason: "matched-en" };
  }
  if (single === "de") {
    return { raw, normalized: "de", reliable: true, reason: "matched-de" };
  }
  if (single === "unsupported") {
    return { raw, normalized: "unsupported", reliable: true, reason: "matched-unsupported" };
  }
  return { raw, normalized: null, reliable: false, reason: "unrecognized" };
}

function parseSingleMetadataToken(token: string): "en" | "de" | "unsupported" | null {
  const cleaned = token.trim().replace(/^["'([{\s]+|["')\]}\s]+$/g, "");
  if (!cleaned || UNRELIABLE_META_VALUES.has(cleaned)) return null;

  if (EN_META_CODES.has(cleaned)) return "en";
  if (DE_META_CODES.has(cleaned)) return "de";
  if (KNOWN_UNSUPPORTED_META_CODES.has(cleaned)) return "unsupported";

  // BCP-47 tag with region/script subtag: e.g. en-US, en_GB, de-DE, de-AT, fr-FR, zh-Hans
  const bcp = cleaned.match(/^([a-z]{2,3})[-_][a-z0-9]{2,8}(?:[-_][a-z0-9]{2,8})*$/);
  if (bcp) {
    const primary = bcp[1];
    if (EN_META_CODES.has(primary)) return "en";
    if (DE_META_CODES.has(primary)) return "de";
    if (KNOWN_UNSUPPORTED_META_CODES.has(primary)) return "unsupported";
  }

  // Natural language phrases like "english (us)" or "german (austria)"
  const firstWord = cleaned.split(/\s+/)[0];
  if (EN_META_CODES.has(firstWord)) return "en";
  if (DE_META_CODES.has(firstWord)) return "de";
  if (KNOWN_UNSUPPORTED_META_CODES.has(firstWord)) return "unsupported";

  return null;
}

export function createDocumentLanguageAccumulator(): DocumentLanguageAccumulator {
  return {
    pagesSampled: 0,
    totalWords: 0,
    enStopwordHits: 0,
    deStopwordHits: 0,
    otherLatinStopwordHits: 0,
    germanOrthographyHits: 0,
    nonLatinLetters: 0,
    latinLetters: 0,
    latchedLanguage: null,
    metadataConflictLatched: null,
    pageSamples: {},
    anonSeq: 0,
  };
}

/**
 * Compute conservative heuristic text language features on a text sample (NFC-normalized
 * internally so decomposed NFD German umlauts are recognized identically to NFC).
 *
 * NOTE: Scores are raw discriminative feature counts, NOT calibrated probabilities.
 */
export function detectTextLanguageHeuristic(rawText: string): TextLanguageHeuristicResult {
  const nfc = String(rawText ?? "").normalize("NFC");
  const nonLatinMatches = nfc.match(NON_LATIN_LETTER_RE);
  const latinMatches = nfc.match(LATIN_LETTER_RE);
  const nonLatinLetters = nonLatinMatches ? nonLatinMatches.length : 0;
  const latinLetters = latinMatches ? latinMatches.length : 0;
  const totalLetters = nonLatinLetters + latinLetters;
  const nonLatinLetterRatio = totalLetters > 0 ? nonLatinLetters / totalLetters : 0;

  if (nonLatinLetters >= 15 && nonLatinLetterRatio >= 0.25) {
    return {
      detected: "unsupported",
      wordCount: 0,
      enStopwordHits: 0,
      deStopwordHits: 0,
      otherLatinStopwordHits: 0,
      germanOrthographyHits: 0,
      nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
      mixedLanguage: false,
      reason: "non-latin-script",
    };
  }

  const rawWords = nfc.match(WORD_TOKEN_RE) ?? [];
  const sampleLimit = Math.min(rawWords.length, 400);
  let enStopwordHits = 0;
  let deStopwordHits = 0;
  let otherLatinStopwordHits = 0;
  let germanOrthographyHits = 0;

  for (let i = 0; i < sampleLimit; i++) {
    const w = rawWords[i];
    const low = w.toLowerCase();
    if (EN_STOPWORDS.has(low)) enStopwordHits++;
    if (DE_STOPWORDS.has(low)) deStopwordHits++;
    if (OTHER_LATIN_STOPWORDS.has(low)) otherLatinStopwordHits++;
    if (GERMAN_ORTHO_RE.test(w) || (w.length >= 7 && GERMAN_SUFFIX_RE.test(w))) {
      germanOrthographyHits++;
    }
  }

  return classifyFromCounts({
    wordCount: sampleLimit,
    enStopwordHits,
    deStopwordHits,
    otherLatinStopwordHits,
    germanOrthographyHits,
    nonLatinLetterRatio,
  });
}

function classifyFromCounts(counts: {
  wordCount: number;
  enStopwordHits: number;
  deStopwordHits: number;
  otherLatinStopwordHits: number;
  germanOrthographyHits: number;
  nonLatinLetterRatio: number;
}): TextLanguageHeuristicResult {
  const {
    wordCount,
    enStopwordHits,
    deStopwordHits,
    otherLatinStopwordHits,
    germanOrthographyHits,
    nonLatinLetterRatio,
  } = counts;

  if (nonLatinLetterRatio >= 0.25 && wordCount >= 5) {
    return {
      detected: "unsupported",
      wordCount,
      enStopwordHits,
      deStopwordHits,
      otherLatinStopwordHits,
      germanOrthographyHits,
      nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
      mixedLanguage: false,
      reason: "non-latin-script",
    };
  }

  // German orthographic evidence provides modest tie-breaking support only when German function words also appear.
  const deComposite = deStopwordHits + Math.min(germanOrthographyHits, Math.max(2, deStopwordHits));
  const enComposite = enStopwordHits;

  const mixedLanguage =
    enStopwordHits >= 3 &&
    deStopwordHits >= 3 &&
    Math.max(enStopwordHits, deStopwordHits) < Math.min(enStopwordHits, deStopwordHits) * 2.5;

  // Detect other Latin languages (French, Spanish, Italian, Portuguese, Dutch) cleanly.
  if (
    wordCount >= 10 &&
    otherLatinStopwordHits >= 4 &&
    otherLatinStopwordHits >= enComposite * 1.4 &&
    otherLatinStopwordHits >= deComposite * 1.4
  ) {
    return {
      detected: "unsupported",
      wordCount,
      enStopwordHits,
      deStopwordHits,
      otherLatinStopwordHits,
      germanOrthographyHits,
      nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
      mixedLanguage,
      reason: "other-latin-language-markers",
    };
  }

  // Conservative minimum sample size: either >= 12 words with >= 2 hits, or >= 5 words with >= 3 unambiguous hits.
  const hasMinEvidence =
    (wordCount >= 12 && Math.max(enComposite, deComposite) >= 2) ||
    (wordCount >= 5 && Math.max(enStopwordHits, deStopwordHits) >= 3);

  if (!hasMinEvidence) {
    return {
      detected: "insufficient",
      wordCount,
      enStopwordHits,
      deStopwordHits,
      otherLatinStopwordHits,
      germanOrthographyHits,
      nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
      mixedLanguage,
      reason: "insufficient-text-evidence",
    };
  }

  if (deComposite >= enComposite * 1.5 && deStopwordHits >= 2) {
    return {
      detected: "de",
      wordCount,
      enStopwordHits,
      deStopwordHits,
      otherLatinStopwordHits,
      germanOrthographyHits,
      nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
      mixedLanguage,
      reason: mixedLanguage ? "de-dominant-in-mixed-text" : "de-function-words-and-orthography",
    };
  }

  if (enComposite >= deComposite * 1.5 && enStopwordHits >= 2) {
    return {
      detected: "en",
      wordCount,
      enStopwordHits,
      deStopwordHits,
      otherLatinStopwordHits,
      germanOrthographyHits,
      nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
      mixedLanguage,
      reason: mixedLanguage ? "en-dominant-in-mixed-text" : "en-function-words",
    };
  }

  // Ambiguous / evenly mixed EN-DE or low-density Latin text
  return {
    detected: "unsupported",
    wordCount,
    enStopwordHits,
    deStopwordHits,
    otherLatinStopwordHits,
    germanOrthographyHits,
    nonLatinLetterRatio: Number(nonLatinLetterRatio.toFixed(3)),
    mixedLanguage: mixedLanguage || (enStopwordHits >= 2 && deStopwordHits >= 2),
    reason:
      mixedLanguage || (enStopwordHits >= 2 && deStopwordHits >= 2)
        ? "mixed-language-ambiguous"
        : "low-confidence-language",
  };
}

export interface UpdateAccumulatorOptions {
  /** Logical page identity (e.g. `"page:1"`), shared across zoom, refresh, theme switch, and split views. */
  pageKey?: string;
  /** True when PDF.js `operatorList.lastChunk` is true for this sample. */
  isComplete?: boolean;
}

function recomputeAccumulatorTotals(acc: DocumentLanguageAccumulator): void {
  const samples = Object.values(acc.pageSamples);
  acc.pagesSampled = samples.length;
  let totalWords = 0;
  let enStopwordHits = 0;
  let deStopwordHits = 0;
  let otherLatinStopwordHits = 0;
  let germanOrthographyHits = 0;
  let nonLatinLetters = 0;
  let latinLetters = 0;
  for (const s of samples) {
    totalWords += s.wordCount;
    enStopwordHits += s.enStopwordHits;
    deStopwordHits += s.deStopwordHits;
    otherLatinStopwordHits += s.otherLatinStopwordHits;
    germanOrthographyHits += s.germanOrthographyHits;
    nonLatinLetters += s.nonLatinLetters;
    latinLetters += s.latinLetters;
  }
  acc.totalWords = totalWords;
  acc.enStopwordHits = enStopwordHits;
  acc.deStopwordHits = deStopwordHits;
  acc.otherLatinStopwordHits = otherLatinStopwordHits;
  acc.germanOrthographyHits = germanOrthographyHits;
  acc.nonLatinLetters = nonLatinLetters;
  acc.latinLetters = latinLetters;
}

function getSampleInformationScore(s: {
  wordCount: number;
  nonLatinLetters: number;
}): number {
  return s.wordCount + s.nonLatinLetters;
}

/**
 * Fold a page's text sample into the document-level accumulator (bounded to 8 distinct
 * informative pages to keep cost O(1) and preserve stability on long reports).
 *
 * Page-keyed deduplication & replacement invariants:
 *   - Submitting the same logical `pageKey` repeatedly (zoom, canvas refresh, theme switch,
 *     split view, model-ready refresh, repeat navigation) NEVER double-counts evidence or
 *     consumes an additional slot of the 8-page budget.
 *   - Incremental `operatorList` chunks for the same `pageKey` REPLACE the earlier incomplete
 *     sample whenever the new sample carries strictly more evidence (or upgrades completion).
 */
export function updateDocumentLanguageAccumulator(
  acc: DocumentLanguageAccumulator,
  pageText: string,
  options: UpdateAccumulatorOptions = {},
): TextLanguageHeuristicResult {
  const nfc = String(pageText ?? "").normalize("NFC");
  const nonLatinMatches = nfc.match(NON_LATIN_LETTER_RE);
  const latinMatches = nfc.match(LATIN_LETTER_RE);
  const pageNonLatin = nonLatinMatches ? nonLatinMatches.length : 0;
  const pageLatin = latinMatches ? latinMatches.length : 0;
  const pageRes = detectTextLanguageHeuristic(nfc);
  const isInformative = pageRes.wordCount >= 8 || pageNonLatin >= 15;
  const isComplete = Boolean(options.isComplete);
  const hasExplicitKey =
    typeof options.pageKey === "string" && options.pageKey.trim().length > 0;
  const key = hasExplicitKey
    ? options.pageKey!.trim()
    : `anon-seq:${++acc.anonSeq}`;

  const nextSample: PageLanguageSample = {
    pageKey: key,
    wordCount: pageRes.wordCount,
    enStopwordHits: pageRes.enStopwordHits,
    deStopwordHits: pageRes.deStopwordHits,
    otherLatinStopwordHits: pageRes.otherLatinStopwordHits,
    germanOrthographyHits: pageRes.germanOrthographyHits,
    nonLatinLetters: pageNonLatin,
    latinLetters: pageLatin,
    isInformative,
    isComplete,
  };

  const existing = hasExplicitKey ? acc.pageSamples[key] : undefined;
  let mutated = false;

  if (existing) {
    const nextInfo = getSampleInformationScore(nextSample);
    const prevInfo = getSampleInformationScore(existing);
    const shouldReplace =
      nextInfo > prevInfo ||
      (isComplete && !existing.isComplete && nextInfo >= prevInfo);
    if (shouldReplace) {
      acc.pageSamples[key] = nextSample;
      mutated = true;
    }
  } else if (isInformative && acc.pagesSampled < 8) {
    acc.pageSamples[key] = nextSample;
    mutated = true;
  }

  if (mutated) {
    recomputeAccumulatorTotals(acc);
  }

  const totalLetters = acc.nonLatinLetters + acc.latinLetters;
  const cumNonLatinRatio = totalLetters > 0 ? acc.nonLatinLetters / totalLetters : 0;
  const cumulative = classifyFromCounts({
    wordCount: acc.totalWords,
    enStopwordHits: acc.enStopwordHits,
    deStopwordHits: acc.deStopwordHits,
    otherLatinStopwordHits: acc.otherLatinStopwordHits,
    germanOrthographyHits: acc.germanOrthographyHits,
    nonLatinLetterRatio: cumNonLatinRatio,
  });

  // Document-level latch with hysteresis:
  // Once latched to "en" or "de", only switch if >= 3 distinct informative pages have been
  // sampled AND the opposite language dominates cumulative evidence by >= 2.5x (>= 12 hits).
  if (acc.latchedLanguage === null) {
    if (cumulative.detected === "en" || cumulative.detected === "de" || cumulative.detected === "unsupported") {
      acc.latchedLanguage = cumulative.detected;
    }
  } else if (acc.latchedLanguage === "unsupported") {
    // Allow promoting from unsupported (e.g. cover/TOC page) once clear body prose appears
    if (cumulative.detected === "en" || cumulative.detected === "de") {
      acc.latchedLanguage = cumulative.detected;
    }
  } else if (acc.pagesSampled >= 3) {
    const opposite = acc.latchedLanguage === "en" ? "de" : "en";
    const latchedScore = acc.latchedLanguage === "en" ? acc.enStopwordHits : acc.deStopwordHits;
    const oppScore = opposite === "en" ? acc.enStopwordHits : acc.deStopwordHits;
    if (cumulative.detected === opposite && oppScore >= 12 && oppScore >= Math.max(1, latchedScore) * 2.5) {
      acc.latchedLanguage = opposite;
    }
  }

  return cumulative;
}

/**
 * Resolve effective language according to strict §2 priority:
 *   1. Attachment-level explicit override (`en` / `de` / `off`)
 *   2. Reliable Zotero bibliographic `language` metadata (overridden ONLY when strong document
 *      text overwhelmingly contradicts erroneously tagged metadata, latched with hysteresis)
 *   3. Conservative document-level text detection
 *   4. Native rendering fallback (`unsupported`)
 */
export function resolveDocumentLanguage(params: {
  overrideMode?: LanguageOverrideMode;
  metadataLanguage?: unknown;
  textSample?: string;
  pageKey?: string;
  isComplete?: boolean;
  accumulator?: DocumentLanguageAccumulator;
}): LanguageResolutionResult {
  const overrideMode: LanguageOverrideMode = isValidLanguageOverrideMode(params.overrideMode)
    ? params.overrideMode
    : "auto";
  const metadata = parseZoteroLanguageMetadata(params.metadataLanguage);

  // Priority 1: Attachment-level explicit override
  if (overrideMode === "off") {
    return {
      overrideMode,
      effectiveLanguage: "off",
      source: "attachment-override",
      metadata,
      textHeuristic: null,
      metadataConflict: false,
      mixedLanguageDetected: false,
      detail: "Disabled for this PDF (override)",
    };
  }
  if (overrideMode === "en" || overrideMode === "de") {
    const conflict =
      metadata.reliable &&
      metadata.normalized !== null &&
      metadata.normalized !== overrideMode;
    return {
      overrideMode,
      effectiveLanguage: overrideMode,
      source: "attachment-override",
      metadata,
      textHeuristic: null,
      metadataConflict: conflict,
      mixedLanguageDetected: false,
      detail: overrideMode === "de" ? "Deutsch (manual override)" : "English (manual override)",
    };
  }

  // Evaluate text evidence if provided
  let textHeuristic: TextLanguageHeuristicResult | null = null;
  if (params.accumulator) {
    if (typeof params.textSample === "string" && params.textSample.trim().length > 0) {
      textHeuristic = updateDocumentLanguageAccumulator(params.accumulator, params.textSample, {
        pageKey: params.pageKey,
        isComplete: params.isComplete,
      });
    } else if (params.accumulator.totalWords > 0 || params.accumulator.nonLatinLetters > 0) {
      const totalLetters = params.accumulator.nonLatinLetters + params.accumulator.latinLetters;
      textHeuristic = classifyFromCounts({
        wordCount: params.accumulator.totalWords,
        enStopwordHits: params.accumulator.enStopwordHits,
        deStopwordHits: params.accumulator.deStopwordHits,
        otherLatinStopwordHits: params.accumulator.otherLatinStopwordHits,
        germanOrthographyHits: params.accumulator.germanOrthographyHits,
        nonLatinLetterRatio: totalLetters > 0 ? params.accumulator.nonLatinLetters / totalLetters : 0,
      });
    }
  } else if (typeof params.textSample === "string" && params.textSample.trim().length > 0) {
    textHeuristic = detectTextLanguageHeuristic(params.textSample);
  }

  const mixedLanguageDetected = Boolean(textHeuristic?.mixedLanguage);

  // Priority 2: Reliable Zotero bibliographic metadata
  if (metadata.reliable && metadata.normalized !== null) {
    const acc = params.accumulator;

    // If a metadata conflict was already latched on cumulative document evidence, keep it
    // stably latched under hysteresis so later quotes/abstracts cannot cause oscillation back
    // to erroneous metadata.
    if (
      acc &&
      acc.metadataConflictLatched !== null &&
      acc.metadataConflictLatched !== metadata.normalized
    ) {
      const canRevertToMeta =
        acc.pagesSampled >= 3 &&
        textHeuristic !== null &&
        textHeuristic.detected === metadata.normalized &&
        ((metadata.normalized === "en" &&
          acc.enStopwordHits >= 12 &&
          acc.enStopwordHits >= Math.max(1, acc.deStopwordHits) * 2.5) ||
          (metadata.normalized === "de" &&
            acc.deStopwordHits >= 12 &&
            acc.deStopwordHits >= Math.max(1, acc.enStopwordHits) * 2.5));

      if (!canRevertToMeta) {
        return {
          overrideMode,
          effectiveLanguage: acc.metadataConflictLatched,
          source: "text-detection-metadata-conflict",
          metadata,
          textHeuristic,
          metadataConflict: true,
          mixedLanguageDetected,
          detail: `Detected ${acc.metadataConflictLatched} (metadata "${metadata.raw}" conflicted with document text, latched)`,
        };
      }
      acc.metadataConflictLatched = null;
      acc.latchedLanguage = metadata.normalized;
    }

    // Check for strong, unambiguous contradiction between erroneous metadata and body text
    if (
      textHeuristic &&
      (textHeuristic.detected === "en" || textHeuristic.detected === "de" || textHeuristic.detected === "unsupported") &&
      textHeuristic.detected !== metadata.normalized &&
      !textHeuristic.mixedLanguage
    ) {
      const overwhelmingContradiction =
        (textHeuristic.detected === "de" &&
          textHeuristic.wordCount >= 35 &&
          textHeuristic.deStopwordHits >= 8 &&
          textHeuristic.deStopwordHits >= Math.max(1, textHeuristic.enStopwordHits) * 4) ||
        (textHeuristic.detected === "en" &&
          textHeuristic.wordCount >= 35 &&
          textHeuristic.enStopwordHits >= 8 &&
          textHeuristic.enStopwordHits >= Math.max(1, textHeuristic.deStopwordHits) * 4) ||
        (textHeuristic.detected === "unsupported" &&
          (textHeuristic.nonLatinLetterRatio >= 0.4 ||
            (textHeuristic.wordCount >= 35 &&
              textHeuristic.otherLatinStopwordHits >= 8 &&
              textHeuristic.otherLatinStopwordHits >= Math.max(1, textHeuristic.enStopwordHits, textHeuristic.deStopwordHits) * 3)));

      if (overwhelmingContradiction) {
        if (acc) {
          acc.metadataConflictLatched = textHeuristic.detected;
          acc.latchedLanguage = textHeuristic.detected;
        }
        return {
          overrideMode,
          effectiveLanguage: textHeuristic.detected,
          source: "text-detection-metadata-conflict",
          metadata,
          textHeuristic,
          metadataConflict: true,
          mixedLanguageDetected,
          detail: `Detected ${textHeuristic.detected} (metadata "${metadata.raw}" conflicted with document text)`,
        };
      }
    }

    return {
      overrideMode,
      effectiveLanguage: metadata.normalized,
      source: "zotero-metadata",
      metadata,
      textHeuristic,
      metadataConflict: Boolean(
        textHeuristic &&
          textHeuristic.detected !== "insufficient" &&
          textHeuristic.detected !== metadata.normalized,
      ),
      mixedLanguageDetected,
      detail: `Zotero metadata (${metadata.raw})`,
    };
  }

  // Priority 3: Conservative document/page-text heuristic detection
  const latched = params.accumulator?.latchedLanguage ?? null;
  const textChoice = latched ?? (textHeuristic && textHeuristic.detected !== "insufficient" ? textHeuristic.detected : null);

  if (textChoice === "en" || textChoice === "de") {
    return {
      overrideMode,
      effectiveLanguage: textChoice,
      source: "text-detection",
      metadata,
      textHeuristic,
      metadataConflict: false,
      mixedLanguageDetected,
      detail: mixedLanguageDetected
        ? `Detected ${textChoice} (mixed-language text)`
        : `Detected from document text (${textHeuristic?.reason ?? "latched"})`,
    };
  }

  // Priority 4: Native rendering fallback
  return {
    overrideMode,
    effectiveLanguage: "unsupported",
    source: "native-fallback",
    metadata,
    textHeuristic,
    metadataConflict: false,
    mixedLanguageDetected,
    detail: textHeuristic?.reason
      ? `Native fallback (${textHeuristic.reason})`
      : "Native fallback (language unknown)",
  };
}
