# Colorful-Bionic Multilingual for Zotero v1.2.1 (Release Candidate) — Release Notes

- **Repository:** `https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero`
- **Version:** `1.2.1` (Release Candidate; tag `v1.2.1` not yet created)
- **Add-on ID:** `colorful-bionic-multilingual@mysanlanchi.github.io`
- **Release Candidate Package:** `colorful-bionic-multilingual-1.2.1.xpi` (`508,353` bytes, `19` allowlisted entries, `SOURCE_DATE_EPOCH=1798804200`)
- **SHA-256:** `a13413d837922590466b149f7cb7dea20804420259d82c82cff3232146f8de90`
- **Compatibility:** Zotero `10.0` – `11.*` (Gecko `>= 140`; final public-XPI isolated GUI acceptance on Zotero `10.0.12` and `11.0.1` pending before formal publication)
- **Update Policy:** Manual (`applications.zotero.update_url` uses RFC 6761 non-resolvable `https://colorful-bionic-multilingual.invalid/update.json` to satisfy Zotero 10/11 mandatory manifest validation with zero remote server contact)
- **License:** `AGPL-3.0-or-later` (bundled runtime dependencies: `compromise@14.22.1`, `de-compromise@0.2.0`, `efrt@2.9.1`, `suffix-thumb@6.1.0`, `zotero-plugin-toolkit@7.0.0`, all `MIT`)

---

## Highlights (English)

**Colorful-Bionic Multilingual 1.2.1** is a focused dual-version compatibility patch atop `v1.2.0` allowing a single deterministic `.xpi` to run on both **Zotero 10** and **Zotero 11**.

### What Changed Since `v1.2.0`
- **Zotero 11 Compatibility (`addon/manifest.json`):** Updated `applications.zotero.strict_max_version` from `"10.*"` to `"11.*"` while retaining `strict_min_version: "10.0"` and Gecko `>= 140`.
- **Gecko 153 Bootstrap Subscript Loader (`addon/bootstrap.js`):** Normalized `rootURI` trailing slash and feature-detected `Services.scriptloader.loadSubScriptWithOptions(scriptURL, { target: ctx, allowUnsafeURL: true })` (Mozilla Bug 1974213 / Gecko 153), with automatic fallback to `loadSubScript(scriptURL, ctx)` on Zotero 10 / Gecko 140.
- **Multi-Window View Menu Targeting (`src/modules/menu.ts`):** Preferred `context.menuElem?.ownerDocument?.defaultView?.Zotero_Tabs?.selectedID` before `Zotero.getMainWindow()?.Zotero_Tabs?.selectedID` to avoid removed `ownerGlobal` in Gecko 153 and target the active tab accurately in multi-window Zotero 11 sessions.
- **Unchanged Runtime Scope:** No changes to English (`compromise@14.22.1`) or German (`de-compromise@0.2.0`) NLP engines, `zotero-plugin-toolkit`, PDF.js `showText` / `PageTextPlanner`, built-in themes, `target: "firefox140"`, licensing, plugin ID, or manual update policy. Zero statistical German model weights or restricted corpora are bundled.

### Installation & Verification
1. Verify checksum:
   ```bash
   shasum -a 256 colorful-bionic-multilingual-1.2.1.xpi
   # Expected: a13413d837922590466b149f7cb7dea20804420259d82c82cff3232146f8de90
   ```
2. Disable any older Colorful-Bionic variant in Zotero 10 or 11 (**Tools → Plugins**).
3. Install `colorful-bionic-multilingual-1.2.1.xpi` via the gear icon → **Install Add-on From File…**.

### Reproducible Build
```bash
npm ci
npx tsc --noEmit
npm test
SOURCE_DATE_EPOCH=1798804200 npm run build:public
```

### Verification Status
- `tsc --noEmit`: 0 errors; `npm audit`: 0 vulnerabilities.
- `npm test`: `127/129` passed, `0` failed, `2` skipped (optional `CB_DE_MODEL_PATH` German perceptron model tests, excluded from public release).
- **Pending before formal release:** Isolated-profile GUI verification of the built public `1.2.1` `.xpi` on Zotero `10.0.12` and Zotero `11.0.1`.

### Attribution & AI Disclosure
Maintained by `MysanLanchi` (*Carbon-based Small Model*, `AGPL-3.0-or-later`), preserving full upstream attribution to `DrUsagi (Shaohui Wang)` and `windingwind`. Implementation, tests, audits, and documentation were assisted by AI tools under direct human maintainer direction; legal copyright remains with natural-person authors and AI tools are not copyright holders.

---

## 简体中文简介

**Colorful-Bionic Multilingual for Zotero 1.2.1（Release Candidate）** 是基于 `v1.2.0` 的最小化双版本兼容性补丁版本，使单一 `.xpi` 安装包同时兼容 **Zotero 10** 与 **Zotero 11**。

- **Manifest 兼容范围：** `applications.zotero.strict_max_version` 从 `"10.*"` 调整为 `"11.*"`，保留 `strict_min_version: "10.0"` 与 Gecko `>= 140`。
- **Gecko 153 脚本加载兼容：** `addon/bootstrap.js` 规范化 `rootURI` 末尾斜杠，优先调用 `Services.scriptloader.loadSubScriptWithOptions(scriptURL, { target: ctx, allowUnsafeURL: true })`（Mozilla Bug 1974213），在 Zotero 10 / Gecko 140 上自动回退至 `loadSubScript`。
- **多窗口菜单目标定位：** `src/modules/menu.ts` 优先读取 `context.menuElem?.ownerDocument?.defaultView?.Zotero_Tabs?.selectedID`，避免依赖 Gecko 153 移除的 `ownerGlobal`，修复多窗口场景下的标签页定位。
- **范围保持不变：** 未修改英/德 NLP 引擎、PDF.js 渲染与规划器、主题系统、插件身份、手动更新策略（RFC 6761 `.invalid` 占位符）及 `AGPL-3.0-or-later` 许可，不含任何私人德语模型权重或实验性汉语 NLP 功能。
- **候补包 SHA-256：** `a13413d837922590466b149f7cb7dea20804420259d82c82cff3232146f8de90`（`SOURCE_DATE_EPOCH=1798804200`，`508,353` 字节）。
- **待办：** 正式公开发布前，需在隔离配置下完成最终公开版 `1.2.1` `.xpi` 于 Zotero `10.0.12` 与 `11.0.1` 的实机 GUI 验收。

---

## Kurzfassung (Deutsch)

**Colorful-Bionic Multilingual for Zotero 1.2.1 (Release Candidate)** ist ein gezielter Kompatibilitäts-Patch auf Basis von `v1.2.0`, sodass ein einziges deterministisches `.xpi`-Paket sowohl unter **Zotero 10** als auch unter **Zotero 11** läuft.

- **Manifest-Kompatibilität:** `applications.zotero.strict_max_version` von `"10.*"` auf `"11.*"` erhöht (`strict_min_version: "10.0"`, Gecko `>= 140` unverändert).
- **Gecko-153-Bootstrap-Kompatibilität:** `rootURI`-Schrägstrich-Normalisierung und Feature-Detection für `Services.scriptloader.loadSubScriptWithOptions(..., { target: ctx, allowUnsafeURL: true })` mit Fallback auf `loadSubScript`.
- **Mehrfenster-Menüauflösung:** Bevorzugt `context.menuElem?.ownerDocument?.defaultView?.Zotero_Tabs?.selectedID` vor `Zotero.getMainWindow()?.Zotero_Tabs?.selectedID` (ohne `ownerGlobal`).
- **Unveränderter Funktionsumfang:** Keine Änderungen an NLP-Engines (`compromise@14.22.1`, `de-compromise@0.2.0`), Themes, Lizenz (`AGPL-3.0-or-later`), Add-on-ID oder manueller Update-Strategie; keine privaten Modellgewichte enthalten.
- **SHA-256 (RC-XPI):** `a13413d837922590466b149f7cb7dea20804420259d82c82cff3232146f8de90` (`SOURCE_DATE_EPOCH=1798804200`, `508,353` Bytes).
- **Ausstehend:** Abschließende GUI-Abnahme des öffentlichen `1.2.1`-XPI in isolierten Zotero-`10.0.12`- und `11.0.1`-Profilen vor der Veröffentlichung.
