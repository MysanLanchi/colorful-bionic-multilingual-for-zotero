# Building Colorful-Bionic Multilingual From Source

This document describes how to reproduce the pure-AGPL public build of **Colorful-Bionic Multilingual** cleanly from source code and locked dependencies.

---

## 1. Prerequisites

- **Node.js:** `>= 22.22.0` (verified on macOS `12.7.6` Intel `x86_64` with MacPorts `nodejs22 @22.23.4` + `npm10 @10.9.10`; satisfies `rollup@5.2.1` peer of `de-compromise`'s transitive dev-tool dependency)
- **npm:** bundled with Node.js (uses `package-lock.json` lockfile v3)
- **`zip` / `unzip` CLI:** standard POSIX utilities (macOS / Linux)
- **No Python runtime, no external NLP servers, and no German model files are required.**

---

## 2. Clean Dependency Installation

Install strictly from the locked `package-lock.json` (never use `npm install -f` or `npm audit fix --force`):

```bash
npm ci
```

Verify zero known vulnerabilities and strict TypeScript compilation:

```bash
npm audit
npx tsc --noEmit
```

---

## 3. Running Automated Tests

All unit and integration tests run offline without requiring any German model weights:

```bash
npm test
```

- Tests that require compiled `build/addon/chrome/content/scripts/reader/pdf.js` expect a prior build (`npm run build`).
- Optional tests targeting an external user-provided German model read `CB_DE_MODEL_PATH` if set and skip cleanly otherwise.

---

## 4. Reproducible Pure-AGPL XPI Build

The public XPI builder enforces:
1. Strict TypeScript check (`tsc --noEmit`) + production esbuild bundling (`__CB_ENABLE_TEST_HOOKS__=false`, `minifySyntax: true`, `target: firefox140`).
2. Deterministic `SOURCE_DATE_EPOCH` timestamp (defaults to `git log -1 --format=%ct` when unset) and `TZ=UTC`.
3. Hard exclusion and verification that **zero** local model weights or corpora (`models/`, `*.gz`, `*.conllu`, `*.model.json`) exist inside the built XPI.
4. Sorted ZIP entry ordering and stripped extra filesystem attributes (`zip -q -X -9`).

Run:

```bash
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) npm run build:public
```

*(Produces `build/colorful-bionic-multilingual-<version>.xpi` deterministically; bundles `de-compromise@0.2.0` (`MIT`) and `compromise@14.22.1` (`MIT`) with zero private weights.)*

---

## 5. Post-Build Verification Checklist

1. **SHA-256 Checksum:**
   ```bash
   shasum -a 256 build/*.xpi
   ```
2. **Confirm Zero Test Hooks & Zero Model Weights Inside XPI:**
   - Verify `unzip -Z1 build/*.xpi` contains no `models/`, `.gz`, `.conllu`, or `Roboto-*.ttf`.
   - Verify compiled scripts contain zero occurrences of `__injectTestFault`, `setTestFaultMode`, or `__CB_INIT_TIMEOUT_MS__`.
3. **Byte-Identical Reproducibility Check:**
   - Re-run the build with the same `SOURCE_DATE_EPOCH` in a clean snapshot and confirm identical SHA-256 digest.

---

## 6. Corresponding Source Obligation (`AGPL-3.0-or-later` §6)

Every published `.xpi` release on GitHub must be accompanied by:
- The exact tagged Git commit SHA and complete source archive (automatically published alongside the GitHub Release).
- `package-lock.json` and build scripts used to generate the `.xpi`.
- `SHA256SUMS.txt` covering the `.xpi` and source reference metadata.

*(Current RC `1.2.1` binary package `colorful-bionic-multilingual-1.2.1.xpi`: `SOURCE_DATE_EPOCH=1798804200`, `508,353` bytes, `19` allowlisted files including `LICENSE`, `NOTICE.md`, `COPYRIGHT.md`, and `THIRD_PARTY_LICENSES.md`, SHA-256 `a13413d837922590466b149f7cb7dea20804420259d82c82cff3232146f8de90`. Previous accepted `1.2.0` package: `SOURCE_DATE_EPOCH=1798737398`, `508,239` bytes, SHA-256 `d5cf357e48968a284846b1fe400a27c899c7b986174b446852dfcb7ebfd2ac9f`.)*

---

## 7. Regenerating Documentation Theme SVG Cards

To regenerate `docs/assets/theme-palettes-light.svg` and `docs/assets/theme-palettes-dark.svg` directly from `src/theme/schema.ts` (verifying all 60 HEX values):

```bash
node scripts/generate-theme-palettes.mjs
```
