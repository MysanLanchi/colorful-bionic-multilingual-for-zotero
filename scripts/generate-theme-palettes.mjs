/**
 * Generates Light and Dark theme palette SVG cards directly from
 * `src/theme/schema.ts` (single source of truth — zero duplicated hex values).
 *
 * Uses the repository's existing `esbuild` binary to load the TypeScript theme
 * definitions into an isolated temporary ESM bundle, emits two self-contained
 * responsive SVGs (no external fonts, images, scripts, or network resources),
 * and verifies that all 60 HEX color values (5 themes x 6 categories x 2 modes)
 * match the source code verbatim.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SCHEMA_TS = path.join(REPO, "src/theme/schema.ts");
const ESBUILD = path.join(REPO, "node_modules/.bin/esbuild");
const OUT_DIR = path.join(REPO, "docs/assets");

const CATEGORIES = [
  { key: "noun", label: "Nouns" },
  { key: "verb", label: "Verbs" },
  { key: "conjunction", label: "Conjunctions" },
  { key: "adjective", label: "Adjectives" },
  { key: "adverb", label: "Adverbs" },
  { key: "punctuation", label: "Punctuation" },
];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function relativeLuminance(hex) {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function renderPaletteSvg(themes, mode) {
  const isDark = mode === "dark";
  const width = 920;
  const padX = 28;
  const padTop = 26;
  const headerH = 58;
  const labelColW = 166;
  const colGap = 12;
  const rowGap = 14;
  const cardW = Math.floor((width - padX * 2 - labelColW - colGap * (CATEGORIES.length - 1)) / CATEGORIES.length);
  const cardH = 60;
  const footerH = 30;
  const height = padTop + headerH + themes.length * cardH + (themes.length - 1) * rowGap + footerH + 14;

  // Match Zotero 10 Light (#FFFFFF) and verified Dark PDF canvas (#2E3440)
  const bg = isDark ? "#2E3440" : "#FFFFFF";
  const border = isDark ? "#434C5E" : "#E5E7EB";
  const titleColor = isDark ? "#ECEFF4" : "#111827";
  const subColor = isDark ? "#B8C2D1" : "#4B5563";
  const rowSubColor = isDark ? "#9AA5B4" : "#6B7280";
  const tileBg = isDark ? "#353C4A" : "#F9FAFB";
  const tileBorder = isDark ? "#464F61" : "#E5E7EB";
  const hexColor = isDark ? "#E5E9F0" : "#1F2937";
  const catHeaderColor = isDark ? "#D8DEE9" : "#374151";
  const divider = isDark ? "#3F4757" : "#F0F2F5";

  const title = isDark ? "Dark Mode Theme Palettes" : "Light Mode Theme Palettes";
  const subtitle = isDark
    ? "Zotero 10 Dark Canvas (#2E3440) · 5 built-in themes · 6 visual categories"
    : "Standard White Canvas (#FFFFFF) · 5 built-in themes · 6 visual categories";
  const font = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  const mono = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="title-${mode} desc-${mode}">`,
    `  <title id="title-${mode}">Colorful-Bionic Multilingual — ${escapeXml(title)}</title>`,
    `  <desc id="desc-${mode}">Approved ${mode} palette HEX values for Golden Meadow, Spring Garden, Nord, Catppuccin, and Solarized across Nouns, Verbs, Conjunctions, Adjectives, Adverbs, and Punctuation.</desc>`,
    `  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="14" fill="${bg}" stroke="${border}" stroke-width="1.5"/>`,
    `  <text x="${padX}" y="${padTop + 14}" font-family="${font}" font-size="18" font-weight="700" fill="${titleColor}">${escapeXml(title)}</text>`,
    `  <text x="${padX}" y="${padTop + 34}" font-family="${font}" font-size="12" fill="${subColor}">${escapeXml(subtitle)}</text>`,
  ];

  // Category column headers
  const headerY = padTop + headerH - 6;
  lines.push(
    `  <text x="${padX}" y="${headerY}" font-family="${font}" font-size="11" font-weight="600" letter-spacing="0.04em" fill="${rowSubColor}">THEME</text>`,
  );
  CATEGORIES.forEach((cat, colIdx) => {
    const x = padX + labelColW + colIdx * (cardW + colGap) + cardW / 2;
    lines.push(
      `  <text x="${x}" y="${headerY}" text-anchor="middle" font-family="${font}" font-size="11" font-weight="600" fill="${catHeaderColor}">${escapeXml(cat.label)}</text>`,
    );
  });

  // Theme rows
  themes.forEach((theme, rowIdx) => {
    const y = padTop + headerH + 6 + rowIdx * (cardH + rowGap);
    if (rowIdx > 0) {
      lines.push(
        `  <line x1="${padX}" y1="${y - rowGap / 2}" x2="${width - padX}" y2="${y - rowGap / 2}" stroke="${divider}" stroke-width="1"/>`,
      );
    }
    const badge = theme.id === "academic" ? "default" : theme.id === "gruvbox" ? "id: gruvbox" : `id: ${theme.id}`;
    lines.push(
      `  <text x="${padX}" y="${y + 27}" font-family="${font}" font-size="14" font-weight="650" fill="${titleColor}">${escapeXml(theme.displayName)}</text>`,
      `  <text x="${padX}" y="${y + 44}" font-family="${mono}" font-size="10.5" fill="${rowSubColor}">${escapeXml(badge)}</text>`,
    );

    const palette = theme[mode];
    CATEGORIES.forEach((cat, colIdx) => {
      const hex = String(palette[cat.key]).toUpperCase();
      assert.match(hex, /^#[0-9A-F]{6}$/, `Invalid hex ${hex} in ${theme.id}.${mode}.${cat.key}`);
      const x = padX + labelColW + colIdx * (cardW + colGap);
      const swatchInk = relativeLuminance(hex) > 0.45 ? "#1F2937" : "#FFFFFF";
      lines.push(
        `  <g>`,
        `    <rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="8" fill="${tileBg}" stroke="${tileBorder}" stroke-width="1"/>`,
        `    <rect x="${x + 6}" y="${y + 6}" width="${cardW - 12}" height="28" rx="5" fill="${hex}"/>`,
        `    <text x="${x + cardW / 2}" y="${y + 24}" text-anchor="middle" font-family="${font}" font-size="11" font-weight="700" fill="${swatchInk}">Aa</text>`,
        `    <text x="${x + cardW / 2}" y="${y + 49}" text-anchor="middle" font-family="${mono}" font-size="11.5" font-weight="600" fill="${hexColor}">${hex}</text>`,
        `  </g>`,
      );
    });
  });

  const footerY = height - 14;
  lines.push(
    `  <text x="${padX}" y="${footerY}" font-family="${font}" font-size="10.5" fill="${rowSubColor}">Generated directly from src/theme/schema.ts · Default enabled: Nouns, Verbs, Conjunctions (50% Bionic emphasis)</text>`,
    `</svg>`,
    "",
  );
  return lines.join("\n");
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-palette-svg-"));
try {
  const bundlePath = path.join(tmpDir, "schema.mjs");
  execFileSync(ESBUILD, [
    SCHEMA_TS,
    "--bundle",
    "--format=esm",
    "--platform=node",
    `--outfile=${bundlePath}`,
  ]);
  const schemaMod = await import(`file://${bundlePath}`);
  const themes = schemaMod.createPlaceholderBuiltInThemes();
  assert.equal(themes.length, 5, `Expected 5 built-in themes, got ${themes.length}`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  let verifiedCount = 0;

  for (const mode of ["light", "dark"]) {
    const svg = renderPaletteSvg(themes, mode);
    const outPath = path.join(OUT_DIR, `theme-palettes-${mode}.svg`);
    fs.writeFileSync(outPath, svg, "utf8");

    // Verify every single hex value (30 per SVG, 60 total) matches source verbatim
    for (const theme of themes) {
      for (const cat of CATEGORIES) {
        const expected = String(theme[mode][cat.key]).toUpperCase();
        assert.ok(svg.includes(`fill="${expected}"`), `Missing fill=${expected} in ${outPath}`);
        assert.ok(svg.includes(`>${expected}</text>`), `Missing label ${expected} in ${outPath}`);
        verifiedCount++;
      }
    }
    // Sanity check: no external refs or scripts
    assert.equal(/(<script|http:\/\/|https:\/\/|@font-face|xlink:href)/i.test(svg.replace('xmlns="http://www.w3.org/2000/svg"', "")), false);
  }

  console.log(`Generated Light & Dark SVG theme cards and verified ${verifiedCount}/60 HEX values.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
