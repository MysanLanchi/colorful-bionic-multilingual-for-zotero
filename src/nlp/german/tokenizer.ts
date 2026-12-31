/**
 * Phase 4B — German Surface Tokenizer & Deterministic External Span Mapper
 *
 * Strictly pure TypeScript (zero Node.js imports, compatible with Zotero 10 Gecko 140).
 *
 * Guarantees:
 * - Never modifies, deletes, reorders, or merges characters of the original input.
 * - Every emitted token satisfies `originalText.slice(tok.start, tok.end) === tok.text`
 *   across multi-space, tabs, newlines/CRLF, NBSP (`\u00A0`), and leading/trailing whitespace.
 * - Handles full Unicode letters (`\p{L}` incl. `äöüßẞ`, `éèêçñčšžłøå`), German compound nouns,
 *   hyphenated & truncated compounds, intra-word apostrophes (`geht's`, `gibt’s`, `L'État`,
 *   `Côte-d'Ivoire`) while keeping outer quotes (`'...'`, `"..."`, `„...“`, `«...»`, `` ``...'' ``)
 *   separated, multi-char punctuation (`...`, `--`, `''`, `` `` ``), URLs, academic abbreviations,
 *   German ordinals/dates/decimals, and alphanumeric compounds (`20jährige`, `1990er`).
 * - Provides `mapTokensToExternalSpans()` for PageTextPlan integration strictly via character
 *   offset overlap — NEVER guessing repeated-word positions via string search.
 */
import type {
  ExternalSpanClassification,
  LinguisticTokenResult,
  TokenSpan,
  VisualPosCategory,
} from "../types";

export interface GermanSurfaceToken extends TokenSpan {
  isAbbrev: boolean;
  isUrl: boolean;
  isMultiPunct: boolean;
}

const ABBREV_SET = new Set([
  "z.b.", "d.h.", "u.a.", "bzw.", "vgl.", "ebd.", "abb.", "tab.", "nr.",
  "dr.", "prof.", "mio.", "mrd.", "ca.", "usw.", "etc.", "st.", "v.a.",
  "i.d.r.", "z.t.", "u.u.", "s.",
]);

const URL_TEST_RE = /^(?:https?:\/\/|www\.)/i;
const TRAILING_URL_PUNCT_RE = /[.,;:?!)\]}'"]+$/;
const MULTI_PUNCT_TEST_RE = /^(?:\.{2,}|-{2,}|''|``|–{2,}|—{2,})$/;

/**
 * Constructed via `new RegExp(..., "gu")` so it compiles cleanly under `target: "ES2016"`
 * while using native Unicode property escapes (`\p{L}`) in Gecko 140 / Node 18+.
 *
 * Alternation order (longest/most-specific structural token first):
 *  1. URLs (`https://...`, `http://...`, `www....`) — trailing sentence punct trimmed in loop
 *  2. Standard German academic abbreviations (case-insensitive)
 *  3. Multi-character punctuation (`...`, `--`, `''`, `` `` ``)
 *  4. German dates (`01.05.2010`) and decimals/numbers with optional German ordinal dot
 *     (`15.` followed by space + letter) or German numeral-compound suffix (`20jährige`, `1990er`, `100g`)
 *  5. Truncated German compound head (`Außen-` before `und`/`oder`/`bzw.`/`sowie`)
 *  6. Unicode words with optional intra-word hyphens or intra-word apostrophes (`'` / `’`)
 *  7. Any single remaining non-whitespace character (punctuation, currency, symbols)
 */
const GERMAN_TOKEN_SOURCE = [
  "(?:https?:\\/\\/[^\\s]+|www\\.[^\\s]+)",
  "(?:z\\.B\\.|d\\.h\\.|u\\.a\\.|bzw\\.|vgl\\.|ebd\\.|Abb\\.|Tab\\.|Nr\\.|Dr\\.|Prof\\.|Mio\\.|Mrd\\.|ca\\.|usw\\.|etc\\.|St\\.|v\\.a\\.|i\\.d\\.R\\.|z\\.T\\.|u\\.U\\.)(?![\\p{L}\\p{N}])",
  "(?:\\.{2,}|-{2,}|''|``)",
  "(?:\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}|\\d+(?:[.,]\\d+)*(?:(?:er|jährige[rnsm]?|fach(?:e[rnsm]?)?|%|°C?)|\\.(?=\\s+\\p{L}))?)",
  "(?:\\p{L}+-(?=\\s+(?:und|oder|bzw\\.|sowie)\\b))",
  "(?:\\p{L}+(?:[-'’]\\p{L}+)*)",
  "[^\\s]",
].join("|");

function createGermanTokenRegex(): RegExp {
  return new RegExp(GERMAN_TOKEN_SOURCE, "gu");
}

/**
 * Deterministically tokenize German raw text while preserving exact original UTF-16 spans.
 */
export function tokenizeGermanSurface(text: string): GermanSurfaceToken[] {
  const raw = String(text ?? "");
  if (!raw) return [];

  const tokens: GermanSurfaceToken[] = [];
  const re = createGermanTokenRegex();
  let m: RegExpExecArray | null;

  while ((m = re.exec(raw)) !== null) {
    let tokText = m[0];
    const start = m.index;

    // Trim sentence-ending punctuation off URLs and emit each trailing char with exact span
    if (URL_TEST_RE.test(tokText)) {
      const trailMatch = TRAILING_URL_PUNCT_RE.exec(tokText);
      if (trailMatch && trailMatch.index > 0) {
        const urlPart = tokText.slice(0, trailMatch.index);
        tokens.push({
          text: urlPart,
          start,
          end: start + urlPart.length,
          isAbbrev: false,
          isUrl: true,
          isMultiPunct: false,
        });
        // Rewind regex cursor right after urlPart so trailing punctuation is tokenized normally
        re.lastIndex = start + urlPart.length;
        continue;
      }
      tokens.push({
        text: tokText,
        start,
        end: start + tokText.length,
        isAbbrev: false,
        isUrl: true,
        isMultiPunct: false,
      });
      continue;
    }

    const low = tokText.toLowerCase();
    tokens.push({
      text: tokText,
      start,
      end: start + tokText.length,
      isAbbrev: ABBREV_SET.has(low),
      isUrl: false,
      isMultiPunct: MULTI_PUNCT_TEST_RE.test(tokText),
    });
  }

  return tokens;
}

/**
 * Visual-category priority when multiple internal tokens overlap one external span
 * (e.g., an external span containing a compound word plus trailing punctuation, or a
 * hyphenated split). Content categories outrank punctuation/other.
 */
const VISUAL_PRIORITY: Record<VisualPosCategory, number> = {
  verb: 6,
  noun: 5,
  adjective: 4,
  adverb: 3,
  conjunction: 2,
  punctuation: 1,
  other: 0,
};

/**
 * Map internal German NLP token classifications onto external `PageTextPlan` spans
 * strictly by UTF-16 character-offset overlap `[start, end)`.
 *
 * Never uses `indexOf` or string matching — duplicate words (e.g., `"ein ... ein"`,
 * `"die ... die"`) retain exact occurrence identity unconditionally.
 */
export function mapTokensToExternalSpans(
  internalTokens: readonly LinguisticTokenResult[],
  externalSpans: readonly TokenSpan[],
): ExternalSpanClassification[] {
  const results: ExternalSpanClassification[] = [];
  let cursor = 0;

  for (const ext of externalSpans) {
    // Advance cursor past internal tokens strictly before `ext.start`
    while (cursor < internalTokens.length && internalTokens[cursor].end <= ext.start) {
      cursor++;
    }

    const overlappingIndices: number[] = [];
    let scan = cursor;
    while (scan < internalTokens.length && internalTokens[scan].start < ext.end) {
      if (internalTokens[scan].end > ext.start) {
        overlappingIndices.push(scan);
      }
      scan++;
    }

    if (overlappingIndices.length === 0) {
      results.push({
        text: ext.text,
        start: ext.start,
        end: ext.end,
        visualCategory: "other",
        linguisticTag: "UNMAPPED",
        isSeparableParticle: false,
        sourceTokenIndices: [],
        spanMapped: false,
      });
      continue;
    }

    // Pick best overlapping token: exact span match first, else largest overlap * priority
    let chosenIdx = overlappingIndices[0];
    if (overlappingIndices.length > 1) {
      let bestScore = -1;
      for (const idx of overlappingIndices) {
        const it = internalTokens[idx];
        const overlapLen = Math.min(it.end, ext.end) - Math.max(it.start, ext.start);
        const exactBonus = it.start === ext.start && it.end === ext.end ? 10000 : 0;
        const score = exactBonus + VISUAL_PRIORITY[it.visualCategory] * 1000 + overlapLen;
        if (score > bestScore) {
          bestScore = score;
          chosenIdx = idx;
        }
      }
    }

    const chosen = internalTokens[chosenIdx];
    results.push({
      text: ext.text,
      start: ext.start,
      end: ext.end,
      visualCategory: chosen.visualCategory,
      linguisticTag: chosen.linguisticTag,
      isSeparableParticle: chosen.isSeparableParticle,
      sourceTokenIndices: overlappingIndices,
      spanMapped: true,
    });
  }

  return results;
}
