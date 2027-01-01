# Development & Agent Contribution Guidelines

This repository hosts **Colorful-Bionic Multilingual for Zotero** (`AGPL-3.0-or-later`, Maintainer: `MysanLanchi`).

## 1. Core Boundaries

- **Local-First Runtime:** Keep all NLP and PDF highlighting strictly offline inside Zotero 10 & 11 (`10.0`–`11.*`, Gecko `>= 140`). Never introduce external NLP APIs, telemetry, or automatic model downloads.
- **Forbidden Repository Assets:** Never commit model weights (`models/`, `*.model.json*`), third-party annotated corpora (`*.conllu`), credentials, private keys, `.env` secrets, local user filesystem paths, or copyrighted/private PDFs.
- **Licensing Hygiene:** Preserve `AGPL-3.0-or-later` licensing, upstream attribution (`DrUsagi`, `windingwind`), and full copyright notices/license texts for all bundled runtime dependencies inside `THIRD_PARTY_LICENSES.md` and the packaged `.xpi`.

## 2. Architecture & Stability Rules

- **Default NLP Engines:** English uses `compromise@14.22.1` (`MIT`); German uses `de-compromise@0.2.0` (`MIT`) via `DeCompromiseGermanAdapter`.
- **Source-Level Extensibility:** Keep the `LanguageAdapter` abstraction (`src/nlp/types.ts`) and `docs/CUSTOM_NLP_ADAPTER.md` clean for source-level developer extensions; do not add dynamic code loading or a runtime model-import GUI.
- **PDF.js Isolation:** Preserve the unique patch owner ID `colorful-bionic-multilingual:showText:v1` alongside shared conflict-detection checks (`__CB_READER_CONTROLLER__`, `__cbPatchOwner`, `__cbHookOwner`), keep Zotero Reading Mode excluded, and ensure clean native PDF.js recovery on disable/uninstall.
- **Theme Source of Truth:** Built-in Light/Dark theme palettes live exclusively in `src/theme/schema.ts`. Regenerate `docs/assets/theme-palettes-{light,dark}.svg` via `node scripts/generate-theme-palettes.mjs` if palettes ever change.
- **Identity & Migration:** Maintain `colorful-bionic-multilingual@mysanlanchi.github.io`, manual updates via RFC 6761 `https://colorful-bionic-multilingual.invalid/update.json`, and one-way migration strictly from original upstream `extensions.colorfulBionic.*`.

## 3. Build & Verification

- Install strictly via `npm ci` (never `npm install -f` or `npm audit fix --force`).
- Keep production bundles free of test fault hooks (`__CB_ENABLE_TEST_HOOKS__ = false`) and deterministic via `SOURCE_DATE_EPOCH`.
- Before opening a PR or cutting a release, verify:
  - `npx tsc --noEmit`
  - `npm run build`
  - `npm test`
  - `SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) npm run build:public`
  - `npm audit`
- Never claim Zotero 10/11 GUI verification without running the built `.xpi` in isolated Zotero 10/11 profiles.
