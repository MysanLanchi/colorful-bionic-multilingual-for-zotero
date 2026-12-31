# Third-Party Dependency, Asset, Theme & Model License Inventory

> **Project License:** `AGPL-3.0-or-later`  
> **Audited:** `2026-12-31` (verified against `package.json`, `package-lock.json`, and esbuild metafile of bundled XPI scripts)  
> **Public Release Rule:** Every runtime dependency and static asset shipped inside any public `.xpi` must be unambiguously compatible with `AGPL-3.0-or-later`, with full copyright notices and applicable license texts included inside the `.xpi`.

---

## 1. Runtime Dependencies (Bundled into Public XPI)

| Package | `package.json` Spec | Locked Version | License | AGPL-3.0 Compatible | Public Redistribution Status |
| --- | --- | --- | --- | --- | --- |
| `compromise` | `^14.22.1` | `14.22.1` | `MIT` | Yes | Confirmed cleared (English POS engine) |
| `de-compromise` | `0.2.0` | `0.2.0` | `MIT` | Yes | Confirmed cleared (default rule-based German POS engine; deduplicates `compromise@14.22.1`) |
| `efrt` *(transitive via `compromise`)* | — | `2.9.1` | `MIT` | Yes | Confirmed cleared |
| `suffix-thumb` *(transitive via `compromise`)* | — | `6.1.0` | `MIT` | Yes | Confirmed cleared |
| `zotero-plugin-toolkit` | `^7.0.0` | `7.0.0` | `MIT` | Yes | Confirmed cleared (legacy `debugBridge.ts` removed upstream in `7.0.0`) |

*Non-bundled transitive packages declared by `de-compromise@0.2.0`:* `rollup-plugin-filesize-check@2.0.1` (`MIT`) and its peer `rollup@5.2.1` (`MIT`, requires `node >= 22.22.0`). Verified absent from the bundled runtime XPI scripts (tree-shaken/never imported by `builds/de-compromise.mjs`).

*Removed from upstream `v1.1.0`:* Unused `wink-nlp`, `wink-eng-lite-web-model`, and `wink-pos-tagger` (`MIT`) were removed from production dependencies.

---

## 2. Development & Build Dependencies (Not Bundled into Public XPI)

| Package | `package.json` Spec | Locked Version | License | Notes |
| --- | --- | --- | --- | --- |
| `zotero-plugin-scaffold` | `^0.9.4` | `0.9.4` | `AGPL-3.0-or-later` | Build & scaffold toolchain |
| `zotero-types` | `^4.1.3` | `4.1.3` | `MIT` | Zotero 10 TypeScript definitions |
| `pdfjs-dist` | `^4.8.69` | `4.10.38` | `Apache-2.0` | Type reference only (`devDependencies`) |
| `typescript` | `^5.6.3` | `5.9.3` | `Apache-2.0` | Strict type checking (`tsc --noEmit`) |
| `eslint` | `^9.12.0` | `9.39.5` | `MIT` | Linter |
| `@eslint/js` | `^9.14.0` | `9.39.5` | `MIT` | Linter preset |
| `typescript-eslint` | `^8.14.0` | `8.79.0` | `MIT` | TypeScript ESLint rules |
| `prettier` | `^3.3.3` | `3.10.3` | `MIT` | Formatter |
| `@types/node` | `^22.9.0` | `22.20.8` | `MIT` | Node.js types |

*Transitive Dev Packages (`package-lock.json` v3):* All dev/build-only; none are bundled into `.xpi` release artifacts.

---

## 3. Bundled Static Assets

| Asset | Path | License | AGPL-3.0 Compatible | Notes |
| --- | --- | --- | --- | --- |
| Plugin Icon | `addon/chrome/content/icons/favicon.svg` | `AGPL-3.0-or-later` | Yes | Inherited from upstream `DrUsagi/Colorful-Bionic@e82cd91` |

*Removed from upstream `v1.1.0`:* Six unreferenced `Roboto-*.ttf` fonts (`Apache-2.0`, `1,007,788` bytes uncompressed) were removed from `addon/chrome/content/fonts/` after verifying zero runtime references.

---

## 4. Built-in Theme Palette Provenance

| Theme Display Name (Stable ID) | Origin / Inspiration | License / Attribution | Notes |
| --- | --- | --- | --- |
| **Golden Meadow** (`academic`) | Original palette from maintainer specification + Light/Dark calibration (`Light Adjectives: #5CAEB4`) | `AGPL-3.0-or-later` | Default built-in theme |
| **Spring Garden** (`gruvbox`) | Original palette from maintainer specification + Light/Dark calibration | `AGPL-3.0-or-later` | Stable ID `gruvbox` preserved for config compatibility |
| **Nord** (`nord`) | Inspired by Arctic Ice Studio's Nord palette, adapted for Zotero PDF contrast | `MIT` (Arctic Ice Studio) | Attributed for open-source provenance hygiene |
| **Catppuccin** (`catppuccin`) | Inspired by Catppuccin Latte / Mocha palettes, adapted for Zotero PDF contrast | `MIT` (Catppuccin Org) | Attributed for open-source provenance hygiene |
| **Solarized** (`solarized`) | Inspired by Ethan Schoonover's Solarized palette, adapted for Zotero PDF contrast (`Light Conjunctions: #C28635`) | `MIT` (Ethan Schoonover) | Attributed for open-source provenance hygiene |

---

## 5. Excluded Assets (German Model Weights & Evaluation Corpora)

No statistical German POS model weights and no third-party annotated treebanks (`.conllu`) are included in this repository or in any public `.xpi` package:

| Category | License / Legal Boundary | Status in Public Repository & XPI |
| --- | --- | --- |
| Default German adapter (`src/nlp/german/deCompromiseAdapter.ts`) + `de-compromise@0.2.0` | Original TS wrapper (`AGPL-3.0-or-later`) + `de-compromise` (`MIT`, rule-based) | **Included** (out-of-the-box offline German support) |
| Developer extension interface (`src/nlp/types.ts`, optional `perceptronTagger.ts` / `modelLoader.ts`) | Original TypeScript code (`AGPL-3.0-or-later`); zero bundled weights or corpus sentences | **Included** (source-level extension; not bundled when unused) |
| Statistical German POS weights trained on `UD_German-GSD` (`CC BY-SA 4.0`) | Creative Commons lists one-way `CC BY-SA 4.0` compatibility with `GPL-3.0`, **not** `AGPL-3.0`; derivative status of statistical weights is legally unsettled | **EXCLUDED** (never committed, bundled, or referenced in public runtime) |
| External UD corpora (`UD_German-GSD`, `UD_English-GUM` `CC BY-NC-SA 4.0`, `UD_English-PUD`, `UD_German-PUD`, `UD_German-HDT`) | Non-commercial (`-NC-`), `CC BY-SA`, or academic-use restrictions | **EXCLUDED** (never committed or bundled) |

---

## 6. Full Copyright Notices & License Texts for Bundled Third-Party Runtime Dependencies

All five third-party npm packages bundled into the compiled `.xpi` scripts (`compromise@14.22.1`, `de-compromise@0.2.0`, `efrt@2.9.1`, `suffix-thumb@6.1.0`, and `zotero-plugin-toolkit@7.0.0`) are licensed under the MIT License. Their verbatim copyright notices and complete license texts are reproduced below.

### 6.1 `compromise@14.22.1`, `de-compromise@0.2.0`, `efrt@2.9.1`, `suffix-thumb@6.1.0`

- **Packages & Versions:**
  - `compromise@14.22.1` (`https://github.com/spencermountain/compromise`)
  - `de-compromise@0.2.0` (`https://github.com/nlp-compromise/de-compromise`)
  - `efrt@2.9.1`
  - `suffix-thumb@6.1.0`
- **Verbatim License (`LICENSE` in each package):**

```text
The MIT License (MIT)

Copyright (c) 2026 Spencer Kelly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 6.2 `zotero-plugin-toolkit@7.0.0`

- **Package & Version:** `zotero-plugin-toolkit@7.0.0` (`https://github.com/windingwind/zotero-plugin-toolkit`)
- **Verbatim License (`node_modules/zotero-plugin-toolkit/LICENSE`):**

```text
The MIT License (MIT)
Copyright © 2022 <copyright windingwind>

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
