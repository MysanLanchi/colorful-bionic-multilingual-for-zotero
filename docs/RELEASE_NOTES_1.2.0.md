# Colorful-Bionic Multilingual for Zotero v1.2.0 — Release Notes

- **Repository:** `https://github.com/MysanLanchi/colorful-bionic-multilingual-for-zotero`
- **Version:** `1.2.0` (Tag: `v1.2.0`)
- **Add-on ID:** `colorful-bionic-multilingual@mysanlanchi.github.io`
- **Accepted Package:** `colorful-bionic-multilingual-1.2.0.xpi` (`508,239` bytes, `19` allowlisted entries, `SOURCE_DATE_EPOCH=1798737398`)
- **SHA-256:** `d5cf357e48968a284846b1fe400a27c899c7b986174b446852dfcb7ebfd2ac9f`
- **Compatibility:** Zotero `10.0` – `10.*` (verified on Zotero **`10.0.12`**, 9/9 manual acceptance checks passed)
- **Update Policy:** Manual (`applications.zotero.update_url` uses RFC 6761 non-resolvable `https://colorful-bionic-multilingual.invalid/update.json` to satisfy Zotero 10's mandatory manifest field with zero remote server contact)
- **License:** `AGPL-3.0-or-later` (bundled runtime dependencies: `compromise@14.22.1`, `de-compromise@0.2.0`, `efrt@2.9.1`, `suffix-thumb@6.1.0`, `zotero-plugin-toolkit@7.0.0`, all `MIT`)

---

## Highlights (English)

**Colorful-Bionic Multilingual 1.2.0** is the first public release candidate built as an independent derivative of [`DrUsagi/Colorful-Bionic@v1.1.0`](https://github.com/DrUsagi/Colorful-Bionic) (based on [`windingwind/bionic-for-zotero`](https://github.com/windingwind/bionic-for-zotero)).

### What's New
- **Zotero 10 Compatibility & Stability:** Supports PDF.js 5.7+ `showText(opIdx, glyphs)` and legacy signatures with fail-safe circuit breakers, native `Zotero.MenuManager` menus, vertical split-view support (`_primaryView` + `_secondaryView`), and clean native PDF.js recovery on disable/uninstall.
- **Out-of-the-Box English & German (100% Offline):**
  - English uses `compromise@14.22.1` (`MIT`).
  - German uses lightweight, rule-based `de-compromise@0.2.0` (`MIT`) through `DeCompromiseGermanAdapter`.
  - Zero external APIs, zero Python runtime, zero additional model downloads, and zero privately trained weights or restricted corpora.
- **Five Built-in Light & Dark Themes:** **Golden Meadow** *(default)*, **Spring Garden**, **Nord**, **Catppuccin**, and **Solarized**, covering six visual categories (**Nouns, Verbs, Conjunctions, Adjectives, Adverbs, Punctuation**) with independent toggles, native color pickers, custom JSON themes, and a `0%`–`100%` Bionic emphasis slider.
- **Three-Tier Sparse Configuration:** **Global → Collection (recursive) → This PDF (Attachment)** without modifying bibliographic metadata.
- **Packaging & Isolation Fixes:**
  - Bundled `LICENSE`, `NOTICE.md`, `COPYRIGHT.md`, and `THIRD_PARTY_LICENSES.md` (with verbatim copyright notices and full MIT texts for all 5 bundled runtime dependencies) inside the `.xpi`.
  - Isolated PDF.js patch ownership (`colorful-bionic-multilingual:showText:v1`) so different Colorful-Bionic variants never overwrite or uninstall one another's active hooks.
  - Restored mandatory Zotero 10 `applications.zotero.update_url` using RFC 6761 `.invalid` placeholder.
- **Developer Extensibility (Source-Level):** Custom NLP engines can implement `LanguageAdapter` and rebuild from source (`docs/CUSTOM_NLP_ADAPTER.md`). No runtime model-import GUI or dynamic code loading is included.

### Installation & Verification
1. Verify checksum:
   ```bash
   shasum -a 256 colorful-bionic-multilingual-1.2.0.xpi
   # Expected: d5cf357e48968a284846b1fe400a27c899c7b986174b446852dfcb7ebfd2ac9f
   ```
2. Disable any older Colorful-Bionic variant in Zotero 10 (**Tools → Plugins**).
3. Install `colorful-bionic-multilingual-1.2.0.xpi` via the gear icon → **Install Add-on From File…**.

### Reproducible Build
```bash
npm ci
npx tsc --noEmit
npm test
SOURCE_DATE_EPOCH=1798737398 npm run build:public
```

### Known Limitations
- `de-compromise@0.2.0` is a lightweight rule-based tagger, not a full syntactic parser (`Sowohl`, `fehl` in `schlägt fehl`, `anschließend`, and `heute`/`morgen` may be misclassified).
- Zotero Reading Mode is intentionally excluded.
- Global color pickers in Preferences edit the Light palette; use the Reader **BIO** panel to edit Light and Dark palettes independently.
- Simultaneous active rendering by two Colorful-Bionic variants on the same PDF window is not supported.

### Attribution & AI Disclosure
Maintained by `MysanLanchi` (*Carbon-based Small Model*, `AGPL-3.0-or-later`), preserving full upstream attribution to `DrUsagi (Shaohui Wang)` and `windingwind`. Substantial portions of implementation, tests, audits, and documentation were assisted by AI tools under direct human maintainer direction and acceptance testing; legal copyright remains with natural-person authors and AI tools are not copyright holders.

---

## 简体中文简介

**Colorful-Bionic Multilingual for Zotero 1.2.0** 是基于 `DrUsagi/Colorful-Bionic@v1.1.0` 的独立衍生版本（由 `MysanLanchi` / *碳基小模型* 维护），已通过 **Zotero 10.0.12** 全部九项实机验收。

- **英德双语纯离线开箱即用**：英语使用 `compromise@14.22.1`，德语使用轻量级规则引擎 `de-compromise@0.2.0`（均 `MIT` 协议）；无需外部 API、Python 或额外下载模型，不包含私人训练模型或受限语料。
- **五套浅/深色内置主题与三级继承**：Golden Meadow（默认）、Spring Garden、Nord、Catppuccin、Solarized；支持六类词性着色、`0%–100%` Bionic 强调比例及 **全局 → 收藏夹 → 单篇 PDF** 配置继承。
- **合规与兼容性修正**：`.xpi` 内置完整 `LICENSE`、`NOTICE.md`、`COPYRIGHT.md` 与 `THIRD_PARTY_LICENSES.md`；使用独立渲染标识 `colorful-bionic-multilingual:showText:v1`；保留 Zotero 10 必填的 `applications.zotero.update_url`（RFC 6761 `.invalid` 不可解析占位符，维持手动更新策略）。
- **开发者扩展**：仅支持源码级实现 `LanguageAdapter` 并重新构建（见 `docs/CUSTOM_NLP_ADAPTER.md`），不提供模型导入 GUI。
- **验收包 SHA-256**：`d5cf357e48968a284846b1fe400a27c899c7b986174b446852dfcb7ebfd2ac9f`（对应标签 `v1.2.0`，`SOURCE_DATE_EPOCH=1798737398`）。

---

## Kurzfassung (Deutsch)

**Colorful-Bionic Multilingual for Zotero 1.2.0** ist ein unabhängiger Fork von `DrUsagi/Colorful-Bionic@v1.1.0` (gepflegt von `MysanLanchi` / *Kohlenstoffbasiertes Kleinmodell*) und wurde auf **Zotero 10.0.12** erfolgreich abgenommen (9/9 manuelle Prüfungen bestanden).

- **Englisch & Deutsch offline ab Werk:** Englisch nutzt `compromise@14.22.1`, Deutsch nutzt das regelbasierte `de-compromise@0.2.0` (beide `MIT`) — ohne externe APIs, Python, Downloads, private Modellgewichte oder eingeschränkte Korpora.
- **Fünf Hell-/Dunkel-Themes & Vererbung:** Golden Meadow *(Standard)*, Spring Garden, Nord, Catppuccin und Solarized; sechs visuelle Kategorien, `0 %–100 %` Bionic-Betonung sowie Vererbung über **Global → Sammlung → Diese PDF**.
- **Paket- & Kompatibilitätshinweise:** Vollständige Lizenztexte liegen im `.xpi` bei; eigene Patch-Owner-ID (`colorful-bionic-multilingual:showText:v1`); manuelle Update-Strategie mit RFC-6761-Platzhalter `https://colorful-bionic-multilingual.invalid/update.json` zur Erfüllung der Zotero-10-Manifestprüfung.
- **Entwickler-Erweiterung:** Eigene NLP-Engines können über `LanguageAdapter` auf Quellcode-Ebene eingebunden und neu gebaut werden (`docs/CUSTOM_NLP_ADAPTER.md`).
- **SHA-256 (abgenommenes XPI):** `d5cf357e48968a284846b1fe400a27c899c7b986174b446852dfcb7ebfd2ac9f` (Tag `v1.2.0`, `SOURCE_DATE_EPOCH=1798737398`).
