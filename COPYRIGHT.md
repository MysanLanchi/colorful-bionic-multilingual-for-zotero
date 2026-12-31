# Copyright and Authorship Notice

This repository (**Colorful-Bionic Multilingual**) is a derivative work licensed as a whole under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)**. See [LICENSE](./LICENSE) for the full legal text.

---

## 1. Upstream Copyright Holders (Preserved Intact)

Colorful-Bionic Multilingual derives directly from:

1. **Colorful-Bionic** — `https://github.com/DrUsagi/Colorful-Bionic`
   - **Upstream Author:** DrUsagi (Shaohui Wang)
   - **Upstream Version / Commit:** `v1.1.0` (`e82cd91c62811be9c2f69f026caa570bcf3f7b24`, 2025-04-11)
   - **License:** `AGPL-3.0-or-later`
2. **Bionic for Zotero** — `https://github.com/windingwind/bionic-for-zotero`
   - **Original Author:** windingwind
   - **License:** `AGPL-3.0` / `AGPL-3.0-or-later` *(upstream `LICENSE` is GNU AGPL v3; see `NOTICE.md` for exact upstream baseline verification details)*

All original copyright interests, attribution notices, and upstream Git commit history (`e82cd91`) are preserved without removal or dilution. The maintainer of Colorful-Bionic Multilingual makes **no claim of copyright ownership over upstream code**.

---

## 2. Derivative & Newly Authored Contributions

- **Copyright Holder for Maintainer Contributions:** `MysanLanchi` (`https://github.com/MysanLanchi`, `2025–2026`)
- **Scope of Maintainer Copyright Claim:** Applies **only** to the newly authored, original, and legally copyrightable portions contributed to Colorful-Bionic Multilingual (such as project-specific architecture, configuration design, original source files, tests, documentation, and original color palettes), to the extent protectable under applicable copyright law, and licensed to all recipients under `AGPL-3.0-or-later`.
- **Non-Claim Over Upstream & Third Parties:** Does not claim copyright over upstream code (`DrUsagi`, `windingwind`), third-party npm dependencies (see [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md)), or third-party theme palette inspirations (`Nord`, `Catppuccin`, `Solarized`).

---

## 3. AI-Assisted Development Disclosure

- Portions of the code, test suites, audits, and documentation in this derivative project were created or refined with assistance from AI coding and review tools under direct human maintainer specification, supervision, editing, and verification.
- **No AI Authorship / Copyright Claim:** AI systems are **not** natural-person authors and are **not** listed as copyright holders. Any copyright asserted by the human maintainer covers solely the human-authored and legally protectable elements in accordance with applicable law.

---

## 4. German NLP Engine & Third-Party Weights Policy

- Public releases ship the MIT-licensed, rule-based **`de-compromise@0.2.0`** engine for out-of-the-box German support.
- This repository does **not** include, distribute, or relicense statistical German POS model weights trained on third-party treebanks (such as `UD_German-GSD` under `CC BY-SA 4.0`).
- Third-party developers implementing a custom `LanguageAdapter` from source remain responsible for complying with the license terms of any model weights or corpora they supply. See [GERMAN_MODEL_GUIDE.md](./GERMAN_MODEL_GUIDE.md) and [docs/CUSTOM_NLP_ADAPTER.md](./docs/CUSTOM_NLP_ADAPTER.md).
