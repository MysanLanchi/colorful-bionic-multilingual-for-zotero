# Colorful-Bionic Multilingual for Zotero

**English** | [简体中文](./README.zh-CN.md) | [Deutsch](./README.de.md)

An independent, offline-first Zotero 10 & 11 PDF reading-assistance extension that combines **part-of-speech (POS) color highlighting** with **adjustable Bionic Reading-style emphasis**, a **Light/Dark theme system with collection inheritance**, and **out-of-the-box English and German NLP support**.

> **Independent Fork Disclaimer:** Colorful-Bionic Multilingual for Zotero is an independent derivative of [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic), which itself builds upon [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero). It is **not affiliated with, endorsed by, or an official release of** `DrUsagi` or `windingwind`.

<p align="center">
  <img src="./docs/screenshots/spring-garden-dark.webp" alt="Colorful-Bionic Multilingual in Zotero 10 dark mode using the Spring Garden theme with the native BIO quick panel open" width="900">
</p>

---

## Key Features

- **Zotero 10 & 11 Native Integration:** Built for Zotero 10 & 11 (`10.0`–`11.*`, Gecko `>= 140` / PDF.js 5.7+), using Gecko 153-compatible `Services.scriptloader.loadSubScriptWithOptions` (with fallback to `loadSubScript`), Zotero's native `MenuManager` API with multi-window tab targeting, and fail-safe Canvas `showText` / `executeOperatorList` hooks with automatic fallback to native PDF rendering.
- **100% Local Processing:** All text analysis and highlighting run offline inside Zotero. Document text is never sent to external servers or APIs, and no Python runtime or separate model download is required.
- **English & German Out of the Box:** Supports both English (`compromise@14.22.1`) and German (`de-compromise@0.2.0`) immediately upon installation, with an attachment-level Language Router (`Auto` / `English` / `Deutsch` / `Off`).
- **POS Coloring & Bionic Emphasis:** Highlights up to six visual categories (**Nouns, Verbs, Conjunctions, Adjectives, Adverbs, Punctuation**) with independent toggles and an adjustable **0%–100% Bionic emphasis ratio** (`0%` = color-only mode; punctuation never participates in word-prefix bolding).
- **Three-Tier Sparse Inheritance:** Configure settings at **Global → Collection (recursive parent chain) → This PDF (Attachment)** with per-field overrides and reset controls.
- **Vertical Split View & Live Dark/Light Tracking:** Synchronizes across `_primaryView` and `_secondaryView` and keeps an open **BIO** quick panel aligned with Light/Dark appearance switches.

---

## Color Themes

Colorful-Bionic Multilingual includes **five built-in themes**, each with dedicated **Light** and **Dark** palettes calibrated for Zotero's standard white page and dark PDF canvas (`#2E3440`). Users can:

- Choose among **Golden Meadow** *(default)*, **Spring Garden**, **Nord**, **Catppuccin**, and **Solarized**.
- Edit **Light** and **Dark** palettes independently.
- Enable or disable each of the six visual categories individually.
- Adjust the **Bionic emphasis ratio** (`0%`–`100%`).
- Apply overrides at the **Global**, **Collection**, or **This PDF (Attachment)** level.
- Customize any category color with the native color picker, or create, rename, and import/export custom JSON themes.

<p align="center">
  <img src="./docs/assets/theme-palettes-light.svg" alt="Light mode theme palettes for Golden Meadow, Spring Garden, Nord, Catppuccin, and Solarized across Nouns, Verbs, Conjunctions, Adjectives, Adverbs, and Punctuation" width="900">
</p>

<p align="center">
  <img src="./docs/assets/theme-palettes-dark.svg" alt="Dark mode theme palettes for Golden Meadow, Spring Garden, Nord, Catppuccin, and Solarized across Nouns, Verbs, Conjunctions, Adjectives, Adverbs, and Punctuation" width="900">
</p>

> Both SVG cards are generated directly from `src/theme/schema.ts` via [`scripts/generate-theme-palettes.mjs`](./scripts/generate-theme-palettes.mjs).

---

## Language Support

### English (`compromise@14.22.1`, MIT)
Out-of-the-box local English POS tagging across all six visual categories with multi-word discourse marker handling and bounded sentence caching.

<p align="center">
  <img src="./docs/screenshots/nord-light-english-paper.webp" alt="English academic PDF highlighted with the Nord light theme and BIO quick panel in Zotero 10" width="900">
</p>
<p align="center"><sub>Displayed article: Boutwell et al. (2017), <em>PLOS ONE</em> 12(8): e0183356, DOI: <code>10.1371/journal.pone.0183356</code>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. See <a href="./docs/screenshots/ATTRIBUTION.md">docs/screenshots/ATTRIBUTION.md</a>.</sub></p>

### German (`de-compromise@0.2.0`, MIT)
Out-of-the-box local German POS tagging using the lightweight, rule-based `de-compromise@0.2.0` engine through `DeCompromiseGermanAdapter`. **No privately trained model weights or restricted training corpora are included.** Pure English reading never initializes the German adapter.

<p align="center">
  <img src="./docs/screenshots/spring-garden-light.webp" alt="German sample PDF highlighted out of the box with the Spring Garden light theme in Zotero 10" width="900">
</p>

### Custom Color Editing
Adjust individual category colors live using the native OS color picker without re-running NLP analysis.

<p align="center">
  <img src="./docs/screenshots/custom-color-picker.webp" alt="Live category color customization using the native color picker with the Catppuccin light theme" width="900">
</p>

<details>
  <summary><strong>Screenshot Gallery (More Themes &amp; Mixed-Language Views)</strong></summary>
  <br>
  <p align="center">
    <img src="./docs/screenshots/golden-meadow-dark.webp" alt="Golden Meadow default theme in Zotero 10 dark mode on a German sample PDF" width="860"><br>
    <sub>Golden Meadow (default theme, Dark mode)</sub>
  </p>
  <p align="center">
    <img src="./docs/screenshots/catppuccin-light.webp" alt="Catppuccin light theme on a mixed German and English sample PDF" width="860"><br>
    <sub>Catppuccin (Light mode, mixed German/English text)</sub>
  </p>
  <p align="center">
    <img src="./docs/screenshots/solarized-dark-mixed-language.webp" alt="Solarized dark theme on a mixed German and English sample PDF" width="860"><br>
    <sub>Solarized (Dark mode, mixed German/English text)</sub>
  </p>
</details>

---

## Configuration Scopes

| Scope | Effect |
| --- | --- |
| **Global** | Baseline theme and defaults across your Zotero library (sparse config; built-in themes start with Nouns, Verbs, and Conjunctions enabled at `50%` Bionic emphasis). |
| **Collection** | Overrides inherited recursively along parent → child collections using the session reading context. |
| **This PDF (Attachment)** | Per-document overrides stored independently of Zotero's bibliographic metadata (never mutates item fields). |

---

## Compatibility

| Requirement | Supported Range |
| --- | --- |
| **Zotero** | `10.0` – `11.*` (Gecko `>= 140`; `1.2.1` manual GUI acceptance passed on both **Zotero 10** and **Zotero 11**; older Zotero 7/8 builds are not tested or claimed) |
| **PDF Reader** | Standard Zotero PDF Reader (single view & vertical split view, Light & Dark page appearance) |
| **Zotero Reading Mode** | **Not supported** (explicitly excluded and automatically bypassed) |
| **External Runtimes** | None required (no Python, Node.js, or external NLP service at runtime) |

---

## Installation, Manual Updates & Uninstallation

> **Conflict Warning (Other Colorful-Bionic Variants):** Do **not** keep two Colorful-Bionic or Bionic-for-Zotero plugins enabled at the same time. Both patch PDF.js `CanvasGraphics.showText`. Colorful-Bionic Multilingual uses its own patch owner ID (`colorful-bionic-multilingual:showText:v1`) and refuses to overwrite or uninstall another variant's active patch—disable any older variant before enabling this extension.

### Installation
1. Download `colorful-bionic-multilingual-1.2.1.xpi` and verify its SHA-256 checksum (`SHA256SUMS.txt` when published on GitHub Releases).
   **[Download the latest release](https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero/releases)**
   ⚠️Please download the `.xpi.` file under **Assets**
3. In Zotero 10 or 11, open **Tools → Plugins**.
4. Click the gear icon and choose **Install Add-on From File…**.
5. Select the `.xpi` file, restart Zotero if prompted, open a PDF, and click the **BIO** toolbar button.

### Manual Updates
This release uses a **manual update policy** (no automatic GitHub updates, no auto-download, no telemetry). Because Zotero 10/11 requires a syntactically valid `https://` `applications.zotero.update_url` field in `manifest.json`, this package uses the RFC 6761 reserved non-resolvable placeholder `https://colorful-bionic-multilingual.invalid/update.json`. To update, download a verified new `.xpi` manually and install it over the existing version.

### Uninstallation
Disable or remove **Colorful-Bionic Multilingual** in **Tools → Plugins** and reopen any open PDF tabs. Native PDF.js rendering is restored without altering PDFs, annotations, notes, or your Zotero database.

---

## Known Limitations

- **Lightweight German NLP Engine (`de-compromise@0.2.0`):** The default German engine is a compact, rule-based POS tagger—not a full syntactic parser. Separable verbs, compound words, tokenization boundaries, and context-dependent ambiguities can be misclassified. Observed examples in testing include:
  - `Sowohl` in correlative `Sowohl ... als auch` tagged as `Noun`.
  - Rare/idiomatic separable particle `fehl` (`schlägt fehl`) tagged as `Adverb` instead of `PTKVZ`/`verb`.
  - Adverbial present participle `anschließend` tagged as `Verb`/`Participle`.
  - Temporal adverbs such as `heute` and `morgen` tagged as `Date` (`other`).
  - Raw legal symbol `§` tagged as `Adverb` (guarded to `PUNCT`/`other` by the adapter).
- **English POS Accuracy (`compromise@14.22.1`):** Complex syntactic ambiguities, mathematical formulas, and OCR errors may occasionally be mistagged.
- **Zotero Reading Mode:** Intentionally unsupported and bypassed.
- **Preferences Global Color Pickers:** Global color pickers in Preferences edit the Light palette; use the Reader **BIO** quick panel to edit Light and Dark palettes independently.
- **Non-Latin Scripts:** CJK scripts (`zh-CN,zh-TW,ja-JP,ko-KR`) are disabled by default via `disableForLanguages`.
- **Single-Version Ownership:** Simultaneous active rendering by two Colorful-Bionic plugins on the same PDF window is intentionally not supported.

---

## Custom Local NLP Engine (Developer Extension)

This release does **not** allow end users to import arbitrary model files via a GUI, and includes no dynamic code loader or training platform.

**Developers** who want to integrate a self-trained model or another NLP engine can implement the `LanguageAdapter` interface (`src/nlp/types.ts`), wire it through `createGermanAdapter` in `LanguageRuntimeManager`, and rebuild the `.xpi` from source. Full contract, UTF-16 offset rules, minimal example, and licensing responsibilities are documented in **[docs/CUSTOM_NLP_ADAPTER.md](./docs/CUSTOM_NLP_ADAPTER.md)** and **[GERMAN_MODEL_GUIDE.md](./GERMAN_MODEL_GUIDE.md)**.

---

## Building From Source & Contributing

See **[BUILD.md](./BUILD.md)** for full reproducible build instructions (`npm ci`, `npx tsc --noEmit`, `npm test`, and deterministic `SOURCE_DATE_EPOCH` packaging via `npm run build:public`).

Contributions (bug reports, documentation improvements, rule fixes, or tests) are welcome once the repository is public. Please never include copyrighted PDFs, personal paths, credentials, or uncleared model weights in issues or pull requests.

---

## Attribution, License & AI-Assisted Development Disclosure

- **Repository:** [MysanLanchi/colorful-bionic-multilingual-for-zotero](https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero)
- **License:** [GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)](./LICENSE). Built-in runtime dependencies (`compromise`, `de-compromise`, `efrt`, `suffix-thumb`, `zotero-plugin-toolkit`) are `MIT`-licensed; verbatim copyright notices and full license texts are bundled inside the `.xpi` in [`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md).
- **Upstream Projects:**
  - [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic) (`v1.1.0`, commit `e82cd91c62811be9c2f69f026caa570bcf3f7b24`) by DrUsagi (Shaohui Wang)
  - [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero) by windingwind
- **Copyright & Notices:** See [COPYRIGHT.md](./COPYRIGHT.md), [NOTICE.md](./NOTICE.md), and [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).
- **Screenshot Attribution:** See [docs/screenshots/ATTRIBUTION.md](./docs/screenshots/ATTRIBUTION.md).
- **Maintainer & AI-Assisted Development Disclosure:** Maintained by [`MysanLanchi`](https://github.com/MysanLanchi) (*Carbon-based Small Model*). Substantial portions of this fork's Zotero 10 adaptation, PDF text-planning architecture, theme system, German adapter integration, automated tests, audits, and documentation were drafted or refined with AI coding and review tools under direct human maintainer specification, supervision, code review, and manual acceptance testing. Legal copyright for maintainer contributions remains strictly with the natural-person maintainer `MysanLanchi`; AI tools are not natural-person copyright holders (see [COPYRIGHT.md](./COPYRIGHT.md)).
