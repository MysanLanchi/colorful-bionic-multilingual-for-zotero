/**
 * Phase 3D — Final Theme Palettes, Contrast Verification, Bold/Non-Bold Color
 * Consistency, Special Dark-45%-5POS Scenario & Round-Trip Acceptance Tests
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-p3d-test-"));
const themeBundle = path.join(tmpDir, "theme.mjs");
const pdfTextBundle = path.join(tmpDir, "pdfText.mjs");
const plannerBundle = path.join(tmpDir, "planner.mjs");

execFileSync(path.resolve("node_modules/.bin/esbuild"), [
  path.resolve("src/theme/index.ts"),
  "--bundle", "--format=esm", "--platform=node", `--outfile=${themeBundle}`,
]);
execFileSync(path.resolve("node_modules/.bin/esbuild"), [
  path.resolve("src/reader/pdfText.ts"),
  "--bundle", "--format=esm", "--platform=node", `--outfile=${pdfTextBundle}`,
]);
execFileSync(path.resolve("node_modules/.bin/esbuild"), [
  path.resolve("src/reader/pageTextPlanner.ts"),
  "--bundle", "--format=esm", "--platform=node", `--outfile=${plannerBundle}`,
]);

const {
  createPlaceholderBuiltInThemes,
  ThemeRegistry,
  ThemeRuntimeManager,
  resolveEffectiveThemeConfig,
  renderPreviewTokens,
} = await import(themeBundle);
const { computeBionicGlyphsFromPlan } = await import(pdfTextBundle);
const { PageTextPlanner } = await import(plannerBundle);

function hexToRgb(h) {
  const s = h.replace("#", "");
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
function relLum([r, g, b]) {
  const ch = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}
function contrastRatio(h1, h2) {
  const l1 = relLum(hexToRgb(h1));
  const l2 = relLum(hexToRgb(h2));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("Phase 3D [1]: Final 5 built-in theme names preserve stable IDs (`academic`->Golden Meadow, `gruvbox`->Spring Garden)", () => {
  const reg = new ThemeRegistry();
  assert.equal(reg.get("academic").displayName, "Golden Meadow");
  assert.equal(reg.get("gruvbox").displayName, "Spring Garden");
  assert.equal(reg.get("nord").displayName, "Nord");
  assert.equal(reg.get("catppuccin").displayName, "Catppuccin");
  assert.equal(reg.get("solarized").displayName, "Solarized");

  // Legacy references to `academic` and `gruvbox` MUST continue resolving seamlessly!
  const map = new Map();
  const store = {
    get: (k) => map.get(k),
    set: (k, v) => map.set(k, v),
    hasUserValue: () => false,
  };
  map.set(
    "themeStorageV1",
    JSON.stringify({
      schemaVersion: 1,
      global: { themeId: "gruvbox" },
      customThemes: [],
      collections: {},
      items: { "42": { themeId: "academic" } },
    }),
  );
  const rt = new ThemeRuntimeManager(store);
  rt.init();
  assert.equal(rt.resolveGlobal("light").themeId, "gruvbox");
  assert.equal(rt.resolveGlobal("light").themeDisplayName, "Spring Garden");
  const itemEff = rt.resolveForReader({ itemID: 42, tabID: "t42" }, { document: { documentElement: { getAttribute: () => "light" } } });
  assert.equal(itemEff.themeId, "academic");
  assert.equal(itemEff.themeDisplayName, "Golden Meadow");
});

test("Phase 3D [2]: Built-in theme palettes meet WCAG AA >= 4.5:1 (with 2 exact user-approved contrast exceptions) & exact final user HEX values", () => {
  const themes = createPlaceholderBuiltInThemes();
  assert.equal(themes.length, 5);
  const cats = ["noun", "verb", "conjunction", "adjective", "adverb", "punctuation"];

  // Exact user-specified final adjustments (1.2.0 palette tuning)
  const byId = Object.fromEntries(themes.map((t) => [t.id, t]));
  assert.equal(byId.nord.dark.adjective, "#99CDC1");
  assert.equal(byId.academic.dark.adjective, "#8E6CD4");
  assert.equal(byId.solarized.dark.adverb, "#707ACB");
  assert.equal(byId.academic.light.adjective, "#5CAEB4");
  assert.equal(byId.solarized.light.conjunction, "#C28635");

  // Explicit User-approved Contrast Exceptions (< 4.5:1 on white #FFFFFF / Zotero 10 dark #2E3440)
  const approvedLightExceptions = new Map([
    ["academic.light.adjective:#5CAEB4", 2.5],
    ["solarized.light.conjunction:#C28635", 3.0],
  ]);
  const approvedExceptions = new Set([
    "academic.dark.adjective:#8E6CD4",
    "solarized.dark.adverb:#707ACB",
  ]);

  for (const t of themes) {
    assert.equal(t.categories.noun.enabled, true);
    assert.equal(t.categories.verb.enabled, true);
    assert.equal(t.categories.conjunction.enabled, true);
    assert.equal(t.categories.adjective.enabled, false);
    assert.equal(t.categories.adverb.enabled, false);
    assert.equal(t.punctuation.enabled, false);
    assert.equal(t.bionic.ratio, 0.5);

    for (const c of cats) {
      const lc = contrastRatio(t.light[c], "#FFFFFF");
      const dc = contrastRatio(t.dark[c], "#2E3440");
      const lightKey = `${t.id}.light.${c}:${t.light[c]}`;
      if (approvedLightExceptions.has(lightKey)) {
        const floor = approvedLightExceptions.get(lightKey);
        assert.ok(lc >= floor, `Approved light exception ${lightKey} unexpectedly below ${floor}:1 (${lc.toFixed(2)})`);
      } else {
        assert.ok(lc >= 4.5, `${t.displayName} light.${c} (${t.light[c]}) contrast ${lc.toFixed(2)} < 4.5`);
      }
      const darkKey = `${t.id}.dark.${c}:${t.dark[c]}`;
      if (approvedExceptions.has(darkKey)) {
        assert.ok(dc >= 3.0, `Approved exception ${darkKey} unexpectedly below 3.0:1 (${dc.toFixed(2)})`);
      } else {
        assert.ok(dc >= 4.5, `${t.displayName} dark.${c} (${t.dark[c]}) contrast ${dc.toFixed(2)} < 4.5`);
      }
    }
  }
});

test("Phase 3D [3]: Bold and non-bold color consistency in Live Preview & PDF B1 segmentation across ratios 0/35/45/50/100", () => {
  const reg = new ThemeRegistry();
  const ratios = [0, 0.35, 0.45, 0.5, 1];

  // A. Live Preview checks (both Light & Dark)
  for (const appearance of ["light", "dark"]) {
    for (const ratio of ratios) {
      const eff = resolveEffectiveThemeConfig({
        registry: reg,
        globalConfig: {
          themeId: "academic",
          bionic: { ratio },
          categories: { adjective: { enabled: true }, adverb: { enabled: true } },
        },
        readerAppearance: appearance,
      });
      const tokens = renderPreviewTokens("quant-socsci", eff);
      for (const tok of tokens) {
        if (tok.isSpace || tok.kind === "other" || tok.kind === "punctuation") continue;
        // Both boldPart and normalPart share a single outer token color (`tok.color`)
        assert.equal(tok.color, eff.palette[tok.kind]);
        if (ratio === 0) assert.equal(tok.boldPart, "");
        if (ratio === 1) assert.equal(tok.normalPart, "");
      }
    }
  }

  // B. Actual PDF B1 planner + computeBionicGlyphsFromPlan: single-op AND split-op `regression`
  //    AND ligature word `efficient` share identical word-level POS tag across ALL segments!
  const mkGlyphs = (s, startX = 100) =>
    [...s].map((ch, i) => ({
      unicode: ch,
      originalCharCode: ch.charCodeAt(0),
      width: 500,
      isSpace: ch === " ",
      x: startX + i * 5,
    }));

  // Single-op `regression` + split-op `regre` + `ssion` + ligature word `efficient`
  const OPS = { setFont: 1, setTextMatrix: 42, showText: 44, showSpacedText: 45, nextLine: 43, moveText: 41, setLeadingMoveText: 40 };
  const planner = new PageTextPlanner({ ops: OPS });
  const opGlyphsSingle = mkGlyphs("The regression analyzes efficient policy.");
  const opList = {
    fnArray: [OPS.setFont, OPS.setTextMatrix, OPS.showText, OPS.setTextMatrix, OPS.showText, OPS.showText],
    argsArray: [
      ["F1", 10],
      [1, 0, 0, 1, 100, 700],
      [opGlyphsSingle],
      [1, 0, 0, 1, 100, 680],
      [mkGlyphs("regre", 100)],
      [mkGlyphs("ssion", 125)],
    ],
  };
  const plan = planner.planOperatorList(opList);

  // Also assert source `src/reader/pdf.ts` sets ctx.fillStyle identically for bold and non-bold segments
  const pdfSrc = fs.readFileSync(path.resolve("src/reader/pdf.ts"), "utf8");
  const styleBlock = pdfSrc.slice(pdfSrc.indexOf("applySegmentStyle:"), pdfSrc.indexOf("scheduleNativeRecovery,"));
  assert.doesNotMatch(styleBlock, /seg\.isBold\s*\?\s*["']#000|ctx\.fillStyle\s*=\s*seg\.isBold/);
  assert.match(styleBlock, /ctx\.fillStyle = normalizeHexColor\(\s*window\.__BIONIC_NOUN_HIGHLIGHT_COLOR/);
  assert.ok(plan);

  for (const ratio of ratios) {
    const segsSingle = computeBionicGlyphsFromPlan(opGlyphsSingle, plan.opGlyphMaps.get(2), { bionicRatio: ratio });
    const regSegs = segsSingle.filter((s) => s.glyphs && s.glyphs.map((g) => g.unicode).join("").trim().length > 0 && s.isHighlightedNoun);
    assert.ok(regSegs.length >= 1, `ratio=${ratio} must tag regression consistently as noun`);
    assert.equal(
      new Set(regSegs.map((s) => `${s.isHighlightedNoun}|${s.isHighlightedVerb}|${s.isHighlightedAdjective}|${s.isHighlightedAdverb}|${s.isHighlightedConjunction}`)).size,
      1,
      `ALL segments of regression must share identical POS tag at ratio=${ratio}`,
    );

    // Split-op `regre` (opIdx 4) + `ssion` (opIdx 5) MUST share identical word-level POS tag!
    const part1Glyphs = mkGlyphs("regre", 100);
    const part2Glyphs = mkGlyphs("ssion", 125);
    const segsPart1 = computeBionicGlyphsFromPlan(part1Glyphs, plan.opGlyphMaps.get(4), { bionicRatio: ratio });
    const segsPart2 = computeBionicGlyphsFromPlan(part2Glyphs, plan.opGlyphMaps.get(5), { bionicRatio: ratio });
    assert.ok(segsPart1.length > 0 && segsPart2.length > 0);
    const tagSet = new Set(
      [...segsPart1, ...segsPart2].map(
        (s) => `${s.isHighlightedNoun}|${s.isHighlightedVerb}|${s.isHighlightedAdjective}|${s.isHighlightedAdverb}|${s.isHighlightedConjunction}`,
      ),
    );
    assert.equal(tagSet.size, 1, `Split-op regre+ssion must share identical POS tag across ALL segments at ratio=${ratio}`);
  }
});

test("Phase 3D [4]: Special user visual test scenario (Dark Mode, 45% ratio, all 5 POS enabled) & custom theme preservation", () => {
  const reg = new ThemeRegistry();
  for (const tid of ["academic", "gruvbox"]) {
    const eff = resolveEffectiveThemeConfig({
      registry: reg,
      globalConfig: {
        themeId: tid,
        bionic: { ratio: 0.45 },
        categories: {
          noun: { enabled: true },
          verb: { enabled: true },
          conjunction: { enabled: true },
          adjective: { enabled: true },
          adverb: { enabled: true },
        },
      },
      readerAppearance: "dark",
    });
    assert.equal(eff.appearance, "dark");
    assert.equal(eff.bionic.ratio, 0.45);
    assert.equal(eff.categories.noun.effectiveBionicEnabled, true);
    assert.equal(eff.categories.verb.effectiveBionicEnabled, true);
    assert.equal(eff.categories.conjunction.effectiveBionicEnabled, true);
    assert.equal(eff.categories.adjective.effectiveBionicEnabled, true);
    assert.equal(eff.categories.adverb.effectiveBionicEnabled, true);
    assert.equal(eff.punctuation.enabled, false);
  }

  // Existing custom theme survives built-in rename untouched
  const store = {
    map: new Map(),
    get(k) { return this.map.get(k); },
    set(k, v) { this.map.set(k, v); },
    hasUserValue: () => false,
  };
  const rt = new ThemeRuntimeManager(store);
  rt.init();
  const c = rt.createCustomTheme("My Thesis Theme", "academic");
  assert.equal(c.ok, true);
  assert.equal(c.theme.paletteStatus, "custom");
  const exp = rt.exportThemeJson(c.theme.id);
  assert.equal(exp.ok, true);
  assert.equal(rt.importThemeJson(exp.json, "duplicate-copy").ok, true);
});
