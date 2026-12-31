/**
 * Context-aware English NLP classification module backed by compromise@14.22.1.
 *
 * Phase 2C.1 architecture:
 * - Primary path (`classifySentenceTokens`): full sentence/clause context using
 *   `compromise@14.22.1` + longest-span multi-word discourse markers + bounded
 *   **sentence-keyed** LRU cache (`SentencePosCache`, NEVER keyed by bare word).
 * - Removes legacy destructive affix-override heuristics that misclassified
 *   academic adjectives/nouns (`Constitutional`, `fragmented`, `electoral`) as verbs.
 * - Fallback path (`isVerb`, `isNoun`, `isConjunction`): retained cleanly for Option A
 *   single-operator fail-safe degradation without destructive affix overrides.
 */
import nlp from "compromise";
import {
  isConjunction as checkSingleWordConjunction,
  matchMultiWordConjunctionSpans,
  SINGLE_WORD_CONJUNCTIONS,
} from "./conjunction";
import { BoundedCache, type BoundedCacheStats } from "./boundedCache";

export type PosLabel =
  | "verb"
  | "noun"
  | "conjunction"
  | "adjective"
  | "adverb"
  | "punctuation"
  | "other";

export interface ClassifiedToken {
  text: string;
  start: number;
  end: number;
  label: PosLabel;
}

export interface WordAnalysis {
  word: string;
  isVerb: boolean;
  isNoun: boolean;
  isConjunction: boolean;
  isAdjective: boolean;
  isAdverb: boolean;
}

const ACADEMIC_ABBREVIATIONS = new Set([
  "e.g.", "i.e.", "et", "al.", "fig.", "figs.", "eq.", "eqs.", "tab.",
  "sec.", "ch.", "vol.", "no.", "pp.", "p.", "ed.", "eds.", "cf.", "vs.",
  "viz.", "approx.", "est.", "std.", "dev.", "obs.", "avg.",
]);

const PUNCT_HIGHLIGHT = new Set([",", ";", ".", "?", "!", "，", "；", "。", "？", "！"]);
const NON_WORD_REGEX = /^[\d.,%$€£¥+\-*/=<>≤≥≠≈∑∫∏√±^()[\]{}:;'"“”‘’–—]+$/;
const FORMULA_OP_REGEX = /^[=<>≤≥≠≈+\-*/±]$/;

const DETERMINER_OR_MOD_PREV = new Set([
  "the", "a", "an", "this", "that", "these", "those", "its", "their", "our",
  "his", "her", "my", "your", "some", "any", "each", "every", "such",
  "public", "economic", "fiscal", "electoral", "policy", "institutional",
  "wage", "trade", "labor", "labour", "tax", "debt", "market", "state",
  "federal", "local", "national", "social", "political", "treatment", "omitted",
]);

const VERB_PRECEDING_MARKERS = new Set([
  "to", "may", "can", "could", "will", "would", "shall", "should", "must",
  "might", "has", "have", "had", "is", "are", "was", "were", "be", "been",
  "not", "never", "often", "frequently", "systematically", "also", "recently",
  "further", "directly", "strongly",
]);

const GERUND_PREPOSITIONS = new Set([
  "through", "by", "without", "after", "before", "from", "of", "for", "on", "in", "via",
]);

const LINKING_VERBS = new Set([
  "is", "are", "was", "were", "be", "been", "being", "seem", "seems", "seemed",
  "appear", "appears", "appeared", "remain", "remains", "remained", "become",
  "becomes", "became", "feel", "feels", "felt", "look", "looks", "looked",
]);

const NON_CONTENT_DETERMINERS_ADJ = new Set([
  "the", "a", "an", "this", "that", "these", "those", "my", "your", "his",
  "her", "its", "our", "their", "some", "any", "no", "every", "each", "both",
  "all", "neither", "either", "another", "which", "what", "whose",
]);

const PARTICLE_NEGATION_NOT_ADV = new Set(["not", "n't"]);

const MAX_SENTENCE_CACHE_ENTRIES = 512;
const MAX_FALLBACK_WORD_CACHE_ENTRIES = 2048;

/**
 * Context-aware bounded LRU cache keyed strictly by normalized full sentence text.
 * NEVER uses a bare lowercase word as cache key for context-dependent POS results.
 */
export class SentencePosCache {
  private readonly cache: BoundedCache<string, ClassifiedToken[]>;

  constructor(maxEntries = MAX_SENTENCE_CACHE_ENTRIES) {
    this.cache = new BoundedCache<string, ClassifiedToken[]>(maxEntries);
  }

  static makeKey(sentence: string): string {
    return sentence.replace(/\s+/g, " ").trim();
  }

  get(sentence: string): ClassifiedToken[] | undefined {
    return this.cache.get(SentencePosCache.makeKey(sentence));
  }

  set(sentence: string, value: ClassifiedToken[]): void {
    this.cache.set(SentencePosCache.makeKey(sentence), value);
  }

  clear(): void {
    this.cache.clear();
  }

  getStats(): BoundedCacheStats {
    return this.cache.getStats();
  }
}

const sentencePosCache = new SentencePosCache(MAX_SENTENCE_CACHE_ENTRIES);

// Separate fallback cache used ONLY by Option A single-word fallback
interface FallbackEntry {
  isVerb: boolean;
  isNoun: boolean;
  isConjunction: boolean;
  isAdjective: boolean;
  isAdverb: boolean;
}
const fallbackWordCache = new BoundedCache<string, FallbackEntry>(MAX_FALLBACK_WORD_CACHE_ENTRIES);

export function getSentenceCacheStats(): BoundedCacheStats {
  return sentencePosCache.getStats();
}

export function clearSentenceCache(): void {
  sentencePosCache.clear();
}

export function getPosCacheStats(): BoundedCacheStats {
  return fallbackWordCache.getStats();
}

export function clearPosCache(): void {
  sentencePosCache.clear();
  fallbackWordCache.clear();
}

/**
 * Tokenize an English academic sentence into word/abbreviation/number/punctuation spans.
 */
export function tokenizeAcademicSentence(
  text: string,
): Array<{ text: string; start: number; end: number }> {
  const tokens: Array<{ text: string; start: number; end: number }> = [];
  const regex =
    /\b(?:e\.g\.|i\.e\.|al\.|Fig\.|Eq\.|Sec\.|Tab\.|Vol\.|No\.|pp\.|cf\.|vs\.|ed\.|eds\.)|[A-Za-z]+(?:['’-][A-Za-z]+)*|\d+(?:[.,]\d+)*%?|[≤≥≠≈∑∫±=<>+\-*/$€£]|[.,;?!()[\]:"“”‘’]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    tokens.push({
      text: m[0],
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return tokens;
}

/**
 * Returns true if the entire text contains no alphabetic word requiring NLP
 * (e.g., pure numeric table cells, citations years, or bare formula operators).
 */
export function isPureNumericOrSymbolText(text: string): boolean {
  return !/[A-Za-z]{2,}/.test(text);
}

/**
 * Context-aware sentence/clause POS classifier (primary Phase 2C.1 production path).
 * Uses `compromise@14.22.1` + exact multi-word discourse marker spans + syntactic
 * neighbor disambiguation, backed by a bounded sentence-keyed LRU cache.
 */
export function classifySentenceTokens(
  sentence: string,
  cache: SentencePosCache | null = sentencePosCache,
): ClassifiedToken[] {
  if (!sentence || !sentence.trim()) {
    return [];
  }

  const cached = cache?.get(sentence);
  if (cached) {
    return cached;
  }

  const tokens = tokenizeAcademicSentence(sentence);
  if (tokens.length === 0) {
    return [];
  }

  const lowerTokens = tokens.map((t) => t.text.toLowerCase());
  const labels: PosLabel[] = new Array(tokens.length).fill("other");
  const punctOrSymbolIndices = new Set<number>();

  // 1. Fast pass for punctuation, abbreviations, pure numbers, and formula symbols
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i].text;
    const low = lowerTokens[i];
    if (PUNCT_HIGHLIGHT.has(raw)) {
      labels[i] = "punctuation";
      punctOrSymbolIndices.add(i);
    } else if (ACADEMIC_ABBREVIATIONS.has(low) || NON_WORD_REGEX.test(raw)) {
      labels[i] = "other";
      punctOrSymbolIndices.add(i);
    } else if (
      raw.length === 1 &&
      ((i + 1 < tokens.length && FORMULA_OP_REGEX.test(tokens[i + 1].text)) ||
        (i > 0 && FORMULA_OP_REGEX.test(tokens[i - 1].text)))
    ) {
      // Single-letter statistical/math variable in equation context (e.g., `N = 1,240`, `p < 0.01`)
      labels[i] = "other";
      punctOrSymbolIndices.add(i);
    }
  }

  // Fast exit for pure numeric/table/formula cells — zero wasted compromise() calls!
  if (isPureNumericOrSymbolText(sentence)) {
    const fastResult = tokens.map((t, idx) => ({ ...t, label: labels[idx] }));
    cache?.set(sentence, fastResult);
    return fastResult;
  }

  // 2. Multi-word discourse markers (exact consecutive span only)
  const markerMask = matchMultiWordConjunctionSpans(lowerTokens, punctOrSymbolIndices);
  for (let i = 0; i < tokens.length; i++) {
    if (markerMask[i]) {
      labels[i] = "conjunction";
    }
  }

  // 3. Full-sentence compromise@14.22.1 POS tagging (NO destructive affix overrides)
  const doc = nlp(sentence);
  const jsonSentences = doc.json({
    terms: { tags: true, normal: true },
  }) as Array<{ terms?: Array<{ text?: string; normal?: string; tags?: string[] }> }>;

  const termQueue: Array<{ text: string; normal: string; tags: Set<string> }> = [];
  for (const s of jsonSentences) {
    for (const term of s.terms || []) {
      termQueue.push({
        text: (term.text || "").toLowerCase(),
        normal: (term.normal || "").toLowerCase(),
        tags: new Set(term.tags || []),
      });
    }
  }

  let qIdx = 0;
  const alignedTerms: Array<{ text: string; normal: string; tags: Set<string> } | null> =
    new Array(tokens.length).fill(null);

  for (let i = 0; i < tokens.length; i++) {
    if (punctOrSymbolIndices.has(i)) continue;
    const low = lowerTokens[i];
    for (let look = qIdx; look < Math.min(termQueue.length, qIdx + 4); look++) {
      const cand = termQueue[look];
      const stripped = cand.text.replace(/[.,;?!:()[\]]+$/g, "");
      if (
        cand.text === low ||
        cand.normal === low ||
        stripped === low ||
        (low.includes("-") && cand.text.startsWith(low.split("-")[0]))
      ) {
        alignedTerms[i] = cand;
        qIdx = look + 1;
        break;
      }
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    if (markerMask[i] || punctOrSymbolIndices.has(i)) {
      continue;
    }
    const raw = tokens[i].text;
    const low = lowerTokens[i];
    const matchedTerm = alignedTerms[i];

    // Single-word conjunctions (with context disambiguation for `provided`)
    if (SINGLE_WORD_CONJUNCTIONS.has(low)) {
      if (
        low === "provided" &&
        matchedTerm?.tags.has("Verb") &&
        i > 0 &&
        VERB_PRECEDING_MARKERS.has(lowerTokens[i - 1])
      ) {
        labels[i] = "verb";
      } else {
        labels[i] = "conjunction";
      }
      continue;
    }

    if (!matchedTerm) {
      if (/^[A-Z]{2,}$/.test(raw)) {
        labels[i] = "noun";
      }
      continue;
    }

    const tags = matchedTerm.tags;
    if (
      tags.has("Determiner") ||
      tags.has("Preposition") ||
      tags.has("Pronoun")
    ) {
      labels[i] = "other";
      continue;
    }

    const prevLow = i > 0 ? lowerTokens[i - 1] : "";
    const prevTags = i > 0 ? alignedTerms[i - 1]?.tags : undefined;
    const nextTags = i + 1 < tokens.length ? alignedTerms[i + 1]?.tags : undefined;

    // Gerund immediately following a preposition (e.g., "through bargaining") -> noun
    if (tags.has("Gerund") && GERUND_PREPOSITIONS.has(prevLow)) {
      labels[i] = "noun";
      continue;
    }

    // Pre-nominal participial modifier before a noun/adjective
    // (e.g., "omitted controls", "polarized legislatures", "increasing inequality") -> adjective
    const prevAllowsPrenominalMod =
      prevLow === "" ||
      prevTags?.has("Determiner") ||
      prevTags?.has("Preposition") ||
      prevTags?.has("Conjunction") ||
      prevTags?.has("Adverb") ||
      prevTags?.has("Adjective") ||
      labels[i - 1] === "punctuation";
    const nextIsNounOrAdj = Boolean(
      nextTags && (nextTags.has("Noun") || (nextTags.has("Adjective") && !nextTags.has("Verb"))),
    );
    if (
      (tags.has("PastTense") || tags.has("Participle")) &&
      !VERB_PRECEDING_MARKERS.has(prevLow) &&
      prevAllowsPrenominalMod &&
      nextIsNounOrAdj &&
      !nextTags?.has("Verb")
    ) {
      labels[i] = "adjective";
      continue;
    }

    const isVerbTag = tags.has("Verb") || tags.has("Auxiliary") || tags.has("Modal");
    const isNounTag = tags.has("Noun") || tags.has("Acronym") || tags.has("ProperNoun");
    const isAdjTag =
      (tags.has("Adjective") || tags.has("Comparable") || tags.has("Superlative") || tags.has("Comparative")) &&
      !tags.has("Gerund") &&
      !NON_CONTENT_DETERMINERS_ADJ.has(low);
    const isAdvTag =
      tags.has("Adverb") &&
      !tags.has("Preposition") &&
      !tags.has("Determiner") &&
      !tags.has("Pronoun") &&
      !PARTICLE_NEGATION_NOT_ADV.has(low);

    // Noun-noun compound followed by a finite verb (e.g., "The wage contract stabilizes...")
    if (
      isVerbTag &&
      nextTags &&
      (nextTags.has("Verb") || nextTags.has("Modal") || nextTags.has("Auxiliary")) &&
      !tags.has("Auxiliary") &&
      !tags.has("Modal") &&
      prevTags?.has("Noun")
    ) {
      labels[i] = "noun";
      continue;
    }

    // Explicit 7-class priority & conflict resolution (NO isolated affix overrides):
    //   1. Adverb vs Adjective disambiguation (`fast recovery` vs `grew fast`)
    //   2. Adjective vs Verb disambiguation (`open market` vs `to open`)
    //   3. Adjective vs Noun disambiguation (`economic sanctions` vs `the military`)
    //   4. Verb vs Noun disambiguation (existing Phase 2C.1 rules preserved)
    //   5. Pure Verb / Noun / Adjective / Adverb / Acronym fallback / Other
    if (isAdvTag && isAdjTag) {
      if (nextTags?.has("Noun") || LINKING_VERBS.has(prevLow)) {
        labels[i] = "adjective";
      } else {
        labels[i] = "adverb";
      }
    } else if (isAdjTag && isVerbTag && !isNounTag) {
      if (VERB_PRECEDING_MARKERS.has(prevLow) && !LINKING_VERBS.has(prevLow)) {
        labels[i] = "verb";
      } else if (
        prevAllowsPrenominalMod ||
        LINKING_VERBS.has(prevLow) ||
        nextTags?.has("Noun")
      ) {
        labels[i] = "adjective";
      } else {
        labels[i] = "verb";
      }
    } else if (isAdjTag && isNounTag && !isVerbTag) {
      if (nextTags?.has("Noun") || LINKING_VERBS.has(prevLow) || prevTags?.has("Adverb")) {
        labels[i] = "adjective";
      } else if (DETERMINER_OR_MOD_PREV.has(prevLow) && !nextTags?.has("Noun")) {
        labels[i] = "noun";
      } else if (tags.has("Plural") || tags.has("Singular")) {
        labels[i] = "noun";
      } else {
        labels[i] = "adjective";
      }
    } else if (isVerbTag && !isNounTag && !isAdjTag) {
      labels[i] = "verb";
    } else if (isNounTag && !isVerbTag) {
      labels[i] = "noun";
    } else if (isVerbTag && isNounTag) {
      if (DETERMINER_OR_MOD_PREV.has(prevLow) || prevTags?.has("Adjective")) {
        labels[i] = "noun";
      } else if (VERB_PRECEDING_MARKERS.has(prevLow)) {
        labels[i] = "verb";
      } else if (tags.has("Plural") || tags.has("Singular")) {
        labels[i] = "noun";
      } else {
        labels[i] = "verb";
      }
    } else if (isAdvTag) {
      labels[i] = "adverb";
    } else if (isAdjTag) {
      labels[i] = "adjective";
    } else if (/^[A-Z]{2,}$/.test(raw)) {
      labels[i] = "noun";
    } else {
      labels[i] = "other";
    }
  }

  const result: ClassifiedToken[] = tokens.map((t, idx) => ({
    ...t,
    label: labels[idx],
  }));
  cache?.set(sentence, result);
  return result;
}

function cleanupWord(word: string): string {
  if (!word) return "";
  return word.toLowerCase().replace(/[.,#!$%&*;:{}=\-_`~()?:"'[\]]/g, "");
}

function analyzeSingleWordFallback(word: string): FallbackEntry {
  const cleanWord = cleanupWord(word);
  if (!cleanWord || NON_WORD_REGEX.test(cleanWord) || ACADEMIC_ABBREVIATIONS.has(word.toLowerCase())) {
    return { isVerb: false, isNoun: false, isConjunction: false, isAdjective: false, isAdverb: false };
  }
  const cached = fallbackWordCache.get(cleanWord);
  if (cached !== undefined) {
    return cached;
  }

  const isConj = checkSingleWordConjunction(cleanWord);
  if (isConj) {
    const entry = { isVerb: false, isNoun: false, isConjunction: true, isAdjective: false, isAdverb: false };
    fallbackWordCache.set(cleanWord, entry);
    return entry;
  }

  const doc = nlp(cleanWord);
  const terms = (doc.json({ terms: { tags: true } })[0]?.terms ?? []) as Array<{ tags?: string[] }>;
  const tags = new Set<string>(terms[0]?.tags ?? []);
  const skip = tags.has("Determiner") || tags.has("Preposition") || tags.has("Pronoun");
  const isV = !skip && (tags.has("Verb") || tags.has("Auxiliary") || tags.has("Modal"));
  const isN = !skip && !isV && (tags.has("Noun") || tags.has("Acronym") || tags.has("ProperNoun"));
  const isAdj = !skip && !isV && !isN && !NON_CONTENT_DETERMINERS_ADJ.has(cleanWord) && (tags.has("Adjective") || tags.has("Comparative") || tags.has("Superlative"));
  const isAdv = !skip && !isV && !isN && !isAdj && !PARTICLE_NEGATION_NOT_ADV.has(cleanWord) && tags.has("Adverb");
  const entry = { isVerb: isV, isNoun: isN, isConjunction: false, isAdjective: isAdj, isAdverb: isAdv };
  fallbackWordCache.set(cleanWord, entry);
  return entry;
}

/** Option A single-word fallback verb check (no destructive affix overrides). */
export function isVerb(word: string): boolean {
  return analyzeSingleWordFallback(word).isVerb;
}

/** Option A single-word fallback noun check (no destructive affix overrides). */
export function isNoun(word: string): boolean {
  return analyzeSingleWordFallback(word).isNoun;
}

/** Option A single-word fallback adjective check (Phase 3B). */
export function isAdjective(word: string): boolean {
  return analyzeSingleWordFallback(word).isAdjective;
}

/** Option A single-word fallback adverb check (Phase 3B). */
export function isAdverb(word: string): boolean {
  return analyzeSingleWordFallback(word).isAdverb;
}

/** Context-aware sentence analysis helper (backwards-compatible export). */
export function analyzeText(text: string): WordAnalysis[] {
  return classifySentenceTokens(text).map((t) => ({
    word: t.text,
    isVerb: t.label === "verb",
    isNoun: t.label === "noun",
    isConjunction: t.label === "conjunction",
    isAdjective: t.label === "adjective",
    isAdverb: t.label === "adverb",
  }));
}

export function isConjunction(word: string): boolean {
  return checkSingleWordConjunction(word);
}
