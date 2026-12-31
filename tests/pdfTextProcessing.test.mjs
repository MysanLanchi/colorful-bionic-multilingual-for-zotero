import test from "node:test";
import assert from "node:assert/strict";
import {
  computeBionicGlyphsPure,
  computePunctuationBoldFont,
  darkenColor,
  expandLigaturesForText,
  lightenColor,
  logicalGlyphCharLength,
  normalizeHexColor,
} from "../src/reader/pdfText.ts";
import { computeFont } from "../src/utils/font.ts";

const makeClassifier = (overrides = {}) => ({
  isVerb: (w) => overrides.verbs?.has(w.toLowerCase()) ?? false,
  isNoun: (w) => overrides.nouns?.has(w.toLowerCase()) ?? false,
  isConjunction: (w) => overrides.conj?.has(w.toLowerCase()) ?? false,
});

const g = (unicode) => ({ unicode });
const flattenGlyphs = (segments) => segments.flatMap((s) => s.glyphs);

test("BUG-09: Intraword TJ kerning never splits words, never inflates wordLength, and preserves exact glyph order", () => {
  const input = [
    g("W"), -20, g("a"), -20, g("s"), -15, g("h"), g("i"), g("n"), g("g"), g("t"), g("o"), g("n"),
  ];
  const seenWords = [];
  const segs = computeBionicGlyphsPure(input, {
    isVerb: () => false,
    isNoun: (w) => {
      seenWords.push(w);
      return w === "Washington";
    },
    isConjunction: () => false,
  });

  assert.deepEqual(seenWords, ["Washington"]);
  // Exact input sequence (including every TJ kerning number) preserved in exact order
  assert.deepEqual(flattenGlyphs(segs), input);
  // Washington (10 logical chars) -> ceil(10/2) = 5 bold chars (W,a,s,h,i) + attached intraword kerning
  assert.equal(segs.length, 2);
  assert.equal(segs[0].isBold, true);
  assert.equal(segs[0].isHighlightedNoun, true);
  assert.equal(
    segs[0].glyphs.filter((x) => typeof x !== "number").map((x) => x.unicode).join(""),
    "Washi",
  );
  assert.equal(segs[1].isBold, false);
  assert.equal(
    segs[1].glyphs.filter((x) => typeof x !== "number").map((x) => x.unicode).join(""),
    "ngton",
  );
});

test("BUG-09: Large negative TJ acts as implicit space while positive kerning stays intraword", () => {
  const input = [
    g("T"), 80, g("e"), g("s"), g("t"),
    -180,
    g("r"), g("e"), g("f"), g("o"), g("r"), g("m"),
  ];
  const seen = [];
  const segs = computeBionicGlyphsPure(input, {
    isVerb: () => false,
    isNoun: (w) => {
      seen.push(w);
      return false;
    },
    isConjunction: () => false,
  });

  assert.deepEqual(seen, ["Test", "reform"]);
  assert.deepEqual(flattenGlyphs(segs), input);
  const spaceSeg = segs.find((s) => s.glyphs.length === 1 && s.glyphs[0] === -180);
  assert.ok(spaceSeg);
  assert.equal(spaceSeg.isBold, false);
});

test("BUG-09 R1: configurable fixed default TJ threshold boundaries (-99, -100, -101)", () => {
  const probe = (tj) => {
    const words = [];
    const input = [g("t"), g("r"), g("a"), g("d"), g("e"), tj, g("w"), g("a"), g("r")];
    const segs = computeBionicGlyphsPure(input, {
      isVerb: () => false,
      isNoun: (w) => {
        words.push(w);
        return false;
      },
      isConjunction: () => false,
    });
    assert.deepEqual(flattenGlyphs(segs), input);
    return words;
  };
  assert.deepEqual(probe(-99), ["tradewar"]);
  assert.deepEqual(probe(-100), ["tradewar"]);
  assert.deepEqual(probe(-101), ["trade", "war"]);
});

test("BUG-09: Ligatures count logical length and are never torn mid-glyph", () => {
  assert.equal(expandLigaturesForText("\uFB01nding"), "finding");
  assert.equal(logicalGlyphCharLength("\uFB01nding"), 7);

  const input = [g("\uFB01"), g("n"), g("d"), g("i"), g("n"), g("g")]; // "finding" (7 chars -> 4 bold)
  const seen = [];
  const segs = computeBionicGlyphsPure(input, {
    isVerb: () => false,
    isNoun: (w) => {
      seen.push(w);
      return false;
    },
    isConjunction: () => false,
  });

  assert.deepEqual(seen, ["finding"]);
  assert.deepEqual(flattenGlyphs(segs), input);
  assert.equal(segs[0].glyphs[0].unicode, "\uFB01");
  assert.equal(segs[0].glyphs.length, 3); // ﬁ(2) + n(1) + d(1) = 4 logical chars
});

test("BUG-09: Hyphens, citations, numbers, formulas, and currency symbols stay clean and ordered", () => {
  const mk = (s) => Array.from(s).map((ch) => g(ch));
  const input = mk("cross-border (North, 1990; α + β = $100)");
  const seen = [];
  const segs = computeBionicGlyphsPure(input, {
    isVerb: () => false,
    isNoun: (w) => {
      seen.push(w);
      return w === "North";
    },
    isConjunction: () => false,
  });

  assert.deepEqual(flattenGlyphs(segs), input);
  assert.ok(seen.includes("cross"));
  assert.ok(seen.includes("border"));
  assert.ok(seen.includes("North"));
  // Pure numbers and math/currency symbols must never be passed to classifier
  assert.ok(!seen.includes("1990"));
  assert.ok(!seen.includes("100"));
  assert.ok(!seen.includes("+"));
  assert.ok(!seen.includes("="));
  assert.ok(!seen.includes("$"));

  const yearGlyphs = segs.filter((s) => s.glyphs.every((x) => /\d/.test(x.unicode)));
  assert.ok(yearGlyphs.length >= 1);
  assert.ok(yearGlyphs.every((s) => !s.isBold && !s.isHighlightedNoun));
});

test("BUG-11: computeFont preserves decimal px sizes, oblique style, guards missing px, and clamps weights/alpha", () => {
  const dec = computeFont({
    font: 'oblique 400 10.5px "Times New Roman", serif',
    alpha: 1,
    opacityContrast: 4,
    weightContrast: 3,
    weightOffset: 0,
  });
  assert.match(dec.bold.font, /^oblique 700 10\.5px "Times New Roman", serif$/);
  assert.match(dec.light.font, /^oblique 400 10\.5px "Times New Roman", serif$/);
  assert.equal(dec.light.alpha, 0.55);

  // Missing px token must NOT slice from -1
  const missingPx = computeFont({
    font: "serif",
    alpha: 1,
    opacityContrast: 20,
    weightContrast: 9,
    weightOffset: 5,
  });
  assert.match(missingPx.bold.font, /12px serif$/);
  assert.equal(missingPx.bold.weight, "900");
  assert.ok(Number(missingPx.light.weight) >= 100);
  assert.equal(missingPx.light.alpha, 0.1);
});

test("BUG-11: color normalization, lighten/darken clamping, and punctuation bold font safety", () => {
  assert.equal(normalizeHexColor("#f5a"), "#FF55AA");
  assert.equal(normalizeHexColor(" #12abef "), "#12ABEF");
  assert.equal(normalizeHexColor("javascript:alert(1)", "#FF5252"), "#FF5252");
  assert.equal(normalizeHexColor(undefined, "#5252FF"), "#5252FF");

  assert.equal(lightenColor("#000000", 5), "#FFFFFF");
  assert.equal(darkenColor("#FFFFFF", 5), "#000000");
  assert.equal(lightenColor("bad-color", 0.3, "#FF00FF"), "#FF00FF");

  // Decimal font size preserved & runaway capped at 72px
  assert.equal(
    computePunctuationBoldFont("normal 400 10.5px sans-serif"),
    "normal 900 21px sans-serif",
  );
  const capped = computePunctuationBoldFont("italic 400 50px Georgia", 72);
  assert.equal(capped, "italic 900 72px Georgia");
  // Font family containing "bold" must not have its family name corrupted
  const familySafe = computePunctuationBoldFont('400 12px "Roboto Bold", sans-serif');
  assert.equal(familySafe, '900 24px "Roboto Bold", sans-serif');
});
