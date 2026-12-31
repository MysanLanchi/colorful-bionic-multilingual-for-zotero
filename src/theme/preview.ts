/**
 * Phase 3C — Offline Academic Reading Preview Fixtures
 *
 * IMPORTANT: These passages use pre-labeled tokens strictly for VISUAL THEME
 * PREVIEW (colors, category toggles, bionic ratio, punctuation, Light/Dark).
 * They are NOT a live NLP accuracy demonstration.
 * All text is original, offline, and free of external dependencies or private data.
 */
import type { EffectiveThemeConfig, VisualCategory } from "./schema";

export type PreviewTokenKind = VisualCategory | "other";

export interface PreviewToken {
  text: string;
  kind: PreviewTokenKind;
  /** True for whitespace tokens rendered as-is. */
  isSpace?: boolean;
}

export interface PreviewSample {
  id: "ir-polsci" | "quant-socsci";
  label: string;
  tokens: PreviewToken[];
}

const tok = (text: string, kind: PreviewTokenKind): PreviewToken => ({ text, kind });
const sp = (): PreviewToken => ({ text: " ", kind: "other", isSpace: true });

function buildTokens(entries: Array<[string, PreviewTokenKind]>): PreviewToken[] {
  const out: PreviewToken[] = [];
  for (let i = 0; i < entries.length; i++) {
    const [text, kind] = entries[i];
    if (i > 0 && kind !== "punctuation") {
      out.push(sp());
    }
    out.push(tok(text, kind));
  }
  return out;
}

export const PREVIEW_SAMPLES: readonly PreviewSample[] = Object.freeze([
  {
    id: "ir-polsci",
    label: "International Relations / Political Science",
    tokens: buildTokens([
      ["Multilateral", "adjective"],
      ["institutions", "noun"],
      ["credibly", "adverb"],
      ["constrain", "verb"],
      ["state-led", "adjective"],
      ["escalation", "noun"],
      [",", "punctuation"],
      ["whereas", "conjunction"],
      ["asymmetric", "adjective"],
      ["interdependence", "noun"],
      ["gradually", "adverb"],
      ["reshapes", "verb"],
      ["coalition", "noun"],
      ["bargaining", "noun"],
      [".", "punctuation"],
      ["Although", "conjunction"],
      ["non-state", "adjective"],
      ["actors", "noun"],
      ["frequently", "adverb"],
      ["challenge", "verb"],
      ["rule-based", "adjective"],
      ["orders", "noun"],
      [",", "punctuation"],
      ["durable", "adjective"],
      ["treaties", "noun"],
      ["still", "adverb"],
      ["sustain", "verb"],
      ["cooperation", "noun"],
      ["and", "conjunction"],
      ["institutionalization", "noun"],
      [".", "punctuation"],
    ]),
  },
  {
    id: "quant-socsci",
    label: "Quantitative Social Science",
    tokens: buildTokens([
      ["Our", "other"],
      ["difference-in-differences", "adjective"],
      ["estimator", "noun"],
      ["consistently", "adverb"],
      ["identifies", "verb"],
      ["causal", "adjective"],
      ["effects", "noun"],
      ["across", "other"],
      ["cross-border", "adjective"],
      ["municipalities", "noun"],
      [",", "punctuation"],
      ["because", "conjunction"],
      ["parallel", "adjective"],
      ["trends", "noun"],
      ["empirically", "adverb"],
      ["hold", "verb"],
      ["before", "conjunction"],
      ["policy", "noun"],
      ["implementation", "noun"],
      [".", "punctuation"],
      ["However", "conjunction"],
      [",", "punctuation"],
      ["heterogeneous", "adjective"],
      ["spillovers", "noun"],
      ["substantially", "adverb"],
      ["widen", "verb"],
      ["standard", "adjective"],
      ["errors", "noun"],
      ["and", "conjunction"],
      ["attenuate", "verb"],
      ["counterfactual", "adjective"],
      ["precision", "noun"],
      [".", "punctuation"],
    ]),
  },
]);

export interface PreviewRenderedToken {
  text: string;
  boldPart: string;
  normalPart: string;
  color: string | null;
  boldWholePunctuation: boolean;
  isSpace: boolean;
  kind: PreviewTokenKind;
}

/**
 * Compute styled visual preview tokens using the exact Phase 3 product semantics:
 * - Only enabled categories receive color & bionic bolding.
 * - Disabled categories & `other` keep original neutral style.
 * - `ratio === 0` renders color-only (no word-prefix bolding).
 * - Punctuation is controlled independently and NEVER uses word-prefix bolding.
 */
export function renderPreviewTokens(
  sampleId: PreviewSample["id"],
  effective: EffectiveThemeConfig,
): PreviewRenderedToken[] {
  const sample =
    PREVIEW_SAMPLES.find((s) => s.id === sampleId) ?? PREVIEW_SAMPLES[0];
  const ratio = Math.max(0, Math.min(1, effective.bionic.ratio));

  return sample.tokens.map((t) => {
    if (t.isSpace) {
      return {
        text: t.text,
        boldPart: "",
        normalPart: t.text,
        color: null,
        boldWholePunctuation: false,
        isSpace: true,
        kind: t.kind,
      };
    }

    if (!effective.masterEnabled || t.kind === "other") {
      return {
        text: t.text,
        boldPart: "",
        normalPart: t.text,
        color: null,
        boldWholePunctuation: false,
        isSpace: false,
        kind: t.kind,
      };
    }

    if (t.kind === "punctuation") {
      if (!effective.punctuation.enabled) {
        return {
          text: t.text,
          boldPart: "",
          normalPart: t.text,
          color: null,
          boldWholePunctuation: false,
          isSpace: false,
          kind: t.kind,
        };
      }
      return {
        text: t.text,
        boldPart: effective.punctuation.bold ? t.text : "",
        normalPart: effective.punctuation.bold ? "" : t.text,
        color: effective.punctuation.color,
        boldWholePunctuation: effective.punctuation.bold,
        isSpace: false,
        kind: t.kind,
      };
    }

    const catCfg = effective.categories[t.kind];
    if (!catCfg?.enabled) {
      return {
        text: t.text,
        boldPart: "",
        normalPart: t.text,
        color: null,
        boldWholePunctuation: false,
        isSpace: false,
        kind: t.kind,
      };
    }

    const boldLen =
      ratio === 0 || !catCfg.effectiveBionicEnabled
        ? 0
        : ratio >= 1
          ? t.text.length
          : Math.max(1, Math.ceil(t.text.length * ratio));

    return {
      text: t.text,
      boldPart: t.text.slice(0, boldLen),
      normalPart: t.text.slice(boldLen),
      color: catCfg.color,
      boldWholePunctuation: false,
      isSpace: false,
      kind: t.kind,
    };
  });
}
