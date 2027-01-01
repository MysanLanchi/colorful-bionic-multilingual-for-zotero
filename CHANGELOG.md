# Changelog

All notable changes to **Colorful-Bionic Multilingual for Zotero** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), with explicit upstream attribution and AI-assisted development disclosure.

## [1.2.1] — 2027-01-01 (Release Candidate)

### Zotero 10 / 11 Dual-Version Compatibility

Minimal compatibility patch release on top of [`v1.2.0`](#120--2026-12-31) enabling a single deterministic `.xpi` package to install and run on both **Zotero 10** (`10.0`–`10.*`, Gecko `140`) and **Zotero 11** (`11.*`, Gecko `153`). No changes to NLP engines, PDF.js `showText` / `PageTextPlanner` logic, built-in themes, licensing, update policy, or plugin identity.

#### Changed / Fixed
- **Manifest Compatibility Range (`addon/manifest.json`):** Raised `applications.zotero.strict_max_version` from `"10.*"` to `"11.*"` while retaining `strict_min_version: "10.0"`, Gecko `>= 140`, `colorful-bionic-multilingual@mysanlanchi.github.io`, and manual RFC 6761 `update_url` (`https://colorful-bionic-multilingual.invalid/update.json`).
- **Gecko 153 Subscript Loading (`addon/bootstrap.js`):** Normalized `rootURI` trailing slash before constructing `chrome/content/scripts/colorfulBionicMultilingual.js`, and feature-detected `Services.scriptloader.loadSubScriptWithOptions(scriptURL, { target: ctx, allowUnsafeURL: true })` (Mozilla Bug 1974213 / Gecko 153) with automatic fallback to `Services.scriptloader.loadSubScript(scriptURL, ctx)` on Zotero 10 / Gecko 140.
- **Multi-Window View Menu Targeting (`src/modules/menu.ts`):** In `getMenuTargetFromZotero()`, preferred `context.menuElem?.ownerDocument?.defaultView?.Zotero_Tabs?.selectedID` before `Zotero.getMainWindow()?.Zotero_Tabs?.selectedID`, avoiding reliance on removed `ownerGlobal` in Gecko 153 and fixing active-tab resolution across multiple Zotero 11 windows.
- **Compatibility Regression Tests (`tests/zotero11Compat.test.mjs`):** Added 4 unit tests covering `rootURI` normalization, `loadSubScriptWithOptions` / `loadSubScript` dispatch, multi-window `menu.ts` tab resolution, and manifest compatibility bounds; updated `manifestValidation.test.mjs`, `phase6bDeCompromise.test.mjs`, and `phase6bR1Remediation.test.mjs` for `1.2.1` / `11.*`.
- **Packaging Metadata (`package.json` / `package-lock.json`):** Bumped version to `1.2.1` and updated description to Zotero 10 & 11. Kept `zotero-plugin.config.ts` build target at `firefox140`.

#### Release Candidate Verification
- `tsc --noEmit`: 0 errors; `npm audit`: 0 vulnerabilities.
- `npm test`: `127/129` passed, `0` failed, `2` skipped (optional `CB_DE_MODEL_PATH` local German perceptron model tests, excluded from public pure-AGPL+MIT edition).
- Deterministic RC artifact: `colorful-bionic-multilingual-1.2.1.xpi` (`508,353` bytes, `19` allowlisted entries, `SOURCE_DATE_EPOCH=1798804200`, SHA-256 `a13413d837922590466b149f7cb7dea20804420259d82c82cff3232146f8de90`).
- **Pending before final publication:** Live isolated-profile GUI verification of the built public `1.2.1` `.xpi` on both Zotero `10.0.12` and Zotero `11.0.1`.

---

## [1.2.0] — 2026-12-31

### Summary of Derivative Release Since Upstream `v1.1.0` (`e82cd91`)

Built cleanly atop verbatim upstream `DrUsagi/Colorful-Bionic@e82cd91` (`v1.1.0`) and verified on **Zotero 10.0.12** with zero bundled `CC BY-SA 4.0` weights, zero external APIs, and zero private metadata.

#### Compatibility, Isolation & Security
- **Zotero 10 & PDF.js 5.7+ Compatibility:** Adapted `CanvasGraphics[OPS.showText]` for both PDF.js >= 5.7 `showText(opIdx, glyphs)` and legacy `showText(glyphs)` signatures, separated pre-draw vs. partial-draw error recovery with a fail-safe circuit breaker, added isolated patch ownership (`colorful-bionic-multilingual:showText:v1`) alongside shared conflict detection (`__CB_READER_CONTROLLER__`, `__cbPatchOwner`, `__cbHookOwner`), and explicitly excluded Zotero Reading Mode.
- **Zotero 10 Manifest & Manual Updates:** Configured `colorful-bionic-multilingual@mysanlanchi.github.io` for Zotero `10.0`–`10.*` (Gecko `140`) and set required `applications.zotero.update_url` to RFC 6761 non-resolvable `https://colorful-bionic-multilingual.invalid/update.json` (manual update policy, zero remote server contact).
- **Eliminated Legacy `zotero://` Debug Bridge Exposure:** Upgraded `zotero-plugin-toolkit` to `7.0.0`, migrated View menu items to native `Zotero.MenuManager.registerMenu`, removed legacy inline `oncommand` handlers, removed unused `wink-*` production dependencies, and stripped test-only fault hooks via compile-time dead-code elimination (`__CB_ENABLE_TEST_HOOKS__ = false`).
- **Deterministic Packaging & Embedded Licenses:** Removed 6 unreferenced `Roboto-*.ttf` font assets, added deterministic `SOURCE_DATE_EPOCH` XPI packaging (`npm run build:public`), enforced a 19-file allowlist, and bundled `LICENSE`, `NOTICE.md`, `COPYRIGHT.md`, and `THIRD_PARTY_LICENSES.md` (with verbatim copyright notices and full MIT texts for all 5 bundled runtime dependencies) inside the `.xpi`.

#### Stability & PDF Text Processing
- **Multi-Page Discovery & Hook Safety:** Removed hard dependency on page 0 rendering; added visible-page, `currentPageNumber`, all-page, and `eventBus` discovery with initialization timeout teardown and ownership-guarded temporary hooks (`src/reader/tempHooks.ts`).
- **Core PDF Text & Split-View Fixes:** Fixed intraword TJ kerning handling (`DEFAULT_SPACE_KERNING_THRESHOLD = -100`), atomic ligature length counting, lexical vs. typesetting hyphen disambiguation, decimal font sizes, bounded LRU caches (`src/utils/boundedCache.ts`), vertical split-view (`_secondaryView`) support, and Zotero 10 dark-mode `ctx.fillStyle` oscillation after `ctx.restore()`.
- **Refresh Coalescing & Live Editing Stability:** Coalesced concurrent `pdfViewer.refresh()` calls per PDF view window, deduplicated concurrent German readiness callbacks, synchronized `View` menu checkboxes with `ThemeRuntime`, and ensured an open BIO Quick Panel tracks live Light/Dark page appearance switches.
- **Safe Upstream-Only Preference Migration:** Hardened one-way migration strictly from original upstream `extensions.colorfulBionic.*` to `extensions.colorfulBionicMultilingual.*` against prototype pollution while preserving corrupt raw values untouched.

#### Out-of-the-Box English & German NLP (100% Offline)
- **Inline `executeOperatorList` Pre-Scanner (`PageTextPlanner`):** Reconstructs sentence-level context across split `showText` operations with `WeakMap` caching, exact `Tlm`/`Tm` cursor tracking, reverse-position over-stitching guards, and 3-tier fail-safe degradation.
- **English POS (`compromise@14.22.1`, `MIT`):** 7-class context-aware tagging (`noun`, `verb`, `conjunction`, `adjective`, `adverb`, `punctuation`, `other`) with longest-span multi-word discourse markers and bounded sentence caching.
- **German POS (`de-compromise@0.2.0`, `MIT`):** Integrated via `DeCompromiseGermanAdapter` (`src/nlp/german/deCompromiseAdapter.ts`) with exact UTF-16 span anchoring, pronoun-before-noun guard, pure punctuation/symbol guard (`§`), separable verb particle (`PTKVZ → verb`) mapping, and conservative attachment-level Language Router (`Auto` / `English` / `Deutsch` / `Off`).
- **Source-Level Developer Extension:** Preserved the `LanguageAdapter` abstraction and `createGermanAdapter` hook (`docs/CUSTOM_NLP_ADAPTER.md`) without adding a runtime model-import GUI or dynamic code loading.

#### Visual Theme System, Native UI & Documentation
- **Five Built-in Themes with Light & Dark Palettes:** **Golden Meadow** (`academic`, default), **Spring Garden** (`gruvbox`), **Nord**, **Catppuccin**, and **Solarized**, all defaulting to Nouns/Verbs/Conjunctions ON, Adjectives/Adverbs/Punctuation OFF, and 50% Bionic emphasis.
- **Three-Tier Sparse Inheritance:** `Global → Collection (recursive ancestor chain) → This PDF (Attachment)` with Theme Selection Boundary, session-scoped reading context, 0%–100% Bionic emphasis ratio (`0%` = color-only mode), custom theme CRUD, JSON import/export, native color picker, and native Preferences + BIO Quick Panel UI.
- **Trilingual Documentation & Visual Assets:** Added localized [README.md](./README.md) (EN), [README.zh-CN.md](./README.zh-CN.md) (ZH-CN), and [README.de.md](./README.de.md) (DE), 7 privacy-reviewed Zotero 10.0.12 screenshots with [ATTRIBUTION.md](./docs/screenshots/ATTRIBUTION.md), Light/Dark theme palette SVG cards generated from `src/theme/schema.ts`, and [docs/RELEASE_NOTES_1.2.0.md](./docs/RELEASE_NOTES_1.2.0.md).

#### Attribution & AI Disclosure
- **Maintainer:** `MysanLanchi` (human maintainer — *"Carbon-based Small Model"*) directed specifications, architecture, visual acceptance, and release governance.
- **AI Assistance:** Implementation, automated tests, audits, and documentation were assisted by AI tools under direct human oversight; AI tools are not natural-person copyright holders (see [COPYRIGHT.md](./COPYRIGHT.md) and [NOTICE.md](./NOTICE.md)).

---

## [1.1.0] — 2025-04-11 (Upstream `DrUsagi/Colorful-Bionic`)
- Final upstream release (`e82cd91c62811be9c2f69f026caa570bcf3f7b24`) by DrUsagi (Shaohui Wang), based on `windingwind/bionic-for-zotero`.
