/**
 * English conjunction & multi-word discourse marker recognition module.
 *
 * Phase 2C.1 design:
 * - Removes the legacy `PHRASE_FIRST_WORDS` bug (which wrongly flagged standalone
 *   articles/prepositions like `a`, `in`, `on`, `to`, `for`, `of` as conjunctions).
 * - Provides exact longest-span matching for multi-word discourse markers when
 *   full sentence context is available (B1 planner).
 * - Provides clean single-word conjunction lookup for Option A single-op fallback.
 */
import { BoundedCache, type BoundedCacheStats } from "./boundedCache";

export const SINGLE_WORD_CONJUNCTIONS = new Set([
  "and", "but", "or", "nor", "yet", "so",
  "although", "though", "whereas", "while", "because", "since", "unless",
  "until", "if", "whether", "however", "therefore", "nevertheless",
  "nonetheless", "moreover", "furthermore", "consequently", "hence", "thus",
  "accordingly", "otherwise", "conversely", "meanwhile", "similarly",
  "likewise", "alternatively", "subsequently", "besides", "notwithstanding",
  "despite", "provided", "assuming",
]);

const CONJUNCTION_VARIANTS = new Map([
  ["altho", "although"],
  ["whilst", "while"],
]);

/**
 * Curated multi-word discourse markers & phrasal conjunctions sorted longest-first.
 * Matched ONLY when the full consecutive token sequence appears in sentence context.
 */
export const MULTI_WORD_DISCOURSE_MARKERS: string[][] = [
  "due to the fact that",
  "in spite of the fact that",
  "despite the fact that",
  "on the other hand",
  "as a result of",
  "as a consequence of",
  "in addition to",
  "in contrast to",
  "by contrast",
  "on the contrary",
  "as opposed to",
  "even though",
  "even if",
  "as well as",
  "rather than",
  "instead of",
  "so that",
  "in order to",
  "in order that",
  "as a result",
  "for example",
  "for instance",
  "in particular",
  "in other words",
  "that is",
  "such as",
  "in conclusion",
  "in summary",
  "by comparison",
  "in comparison with",
  "as long as",
  "provided that",
  "assuming that",
  "in spite of",
  "because of",
  "due to",
  "given that",
].map((phrase) => phrase.split(" "));

const MAX_CONJUNCTION_CACHE_ENTRIES = 2048;
const conjunctionCache = new BoundedCache<string, boolean>(MAX_CONJUNCTION_CACHE_ENTRIES);

export function getConjunctionCacheStats(): {
  conjunction: BoundedCacheStats;
} {
  return {
    conjunction: conjunctionCache.getStats(),
  };
}

export function clearConjunctionCache(): void {
  conjunctionCache.clear();
}

function cleanupWord(word: string): string {
  if (!word) return "";
  return word.toLowerCase().replace(/[.,#!$%&*;:{}=\-_`~()?:"'[\]]/g, "");
}

/**
 * Match multi-word discourse marker spans on a pre-tokenized lowercase token array.
 * Returns a boolean mask marking every token index that belongs to a matched full span.
 */
export function matchMultiWordConjunctionSpans(
  lowerTokens: string[],
  skipIndices?: Set<number>,
): boolean[] {
  const matched = new Array<boolean>(lowerTokens.length).fill(false);

  for (let i = 0; i < lowerTokens.length; i++) {
    if (matched[i] || skipIndices?.has(i)) {
      continue;
    }
    for (const phrase of MULTI_WORD_DISCOURSE_MARKERS) {
      if (i + phrase.length > lowerTokens.length) {
        continue;
      }
      let allMatch = true;
      for (let j = 0; j < phrase.length; j++) {
        if (skipIndices?.has(i + j) || lowerTokens[i + j] !== phrase[j]) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        for (let j = 0; j < phrase.length; j++) {
          matched[i + j] = true;
        }
        break;
      }
    }
  }

  return matched;
}

/**
 * Single-word conjunction check (used by Option A fallback and single-token paths).
 * Strictly checks unambiguous single-word conjunctions and variants — NEVER flags
 * standalone articles/prepositions (`a`, `in`, `on`, `to`, `for`, `of`).
 */
export function isConjunction(word: string): boolean {
  const cleanedWord = cleanupWord(word);
  if (!cleanedWord) {
    return false;
  }
  const cached = conjunctionCache.get(cleanedWord);
  if (cached !== undefined) {
    return cached;
  }

  const result =
    SINGLE_WORD_CONJUNCTIONS.has(cleanedWord) ||
    CONJUNCTION_VARIANTS.has(cleanedWord);
  conjunctionCache.set(cleanedWord, result);
  return result;
}
