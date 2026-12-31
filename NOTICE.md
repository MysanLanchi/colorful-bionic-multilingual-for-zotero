# Upstream Attribution, License Notice & Fork Disclaimer

## Independent Derivative Notice

**Colorful-Bionic Multilingual** is an **independent, community-maintained fork** derived from [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic), which itself builds upon [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero).

- This project is **not affiliated with, endorsed by, or an official release of** `DrUsagi` or `windingwind`.
- Original upstream Git commit history (`851af43`, `73300c8`, `e82cd91`, tag `v1.1.0`), copyright notices, and the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)** are preserved in full (see [LICENSE](./LICENSE) and [COPYRIGHT.md](./COPYRIGHT.md)).
- All derivative distributions and modifications to the plugin source code remain licensed under **`AGPL-3.0-or-later`** in accordance with AGPL-3.0 Sections 4, 5, and 6.

## Upstream Sources & Verified Baselines

| Upstream Project | Author | Verified License | Reference Commit / Tag |
| --- | --- | --- | --- |
| [DrUsagi/Colorful-Bionic](https://github.com/DrUsagi/Colorful-Bionic) | DrUsagi (Shaohui Wang) | `AGPL-3.0-or-later` (`package.json` + `LICENSE`) | `v1.1.0` (`e82cd91c62811be9c2f69f026caa570bcf3f7b24`, 2025-04-11) |
| [windingwind/bionic-for-zotero](https://github.com/windingwind/bionic-for-zotero) | windingwind | GNU AGPL v3 (`AGPL-3.0` / `AGPL-3.0-or-later`) | `v0.1.1` (`f03124cf953acd663eed1f63ad8173f857ad2e51`, 2025-02-02) & `v0.4.3` (`e893a21697d41828648e8372da61e0cdc9019cdb`, 2026-05-27) |

## Public Edition & German NLP Boundary Notice

- **AGPL-3.0 + MIT Public Repository & XPI:** Built strictly from `AGPL-3.0-or-later` source and `MIT`-licensed runtime dependencies (`compromise`, `de-compromise`, `zotero-plugin-toolkit`), containing **zero** bundled `CC BY-SA 4.0` German statistical model weights and **zero** restricted evaluation/training corpora.
- **Out-of-the-Box English & German Support:** English uses `compromise@14.22.1` (`MIT`); German uses rule-based `de-compromise@0.2.0` (`MIT`). Both run 100% offline inside Zotero with zero external APIs, zero Python, and zero automatic downloads.
- **No Uncleared Model Redistribution:** Statistical German POS weights trained on `CC BY-SA 4.0` corpora are **not** bundled, **not** relabeled under AGPL-3.0, and **not** automatically downloaded. No runtime model-import GUI or dynamic code loader is included. Developers who want custom models can implement `LanguageAdapter` in source and rebuild (see [docs/CUSTOM_NLP_ADAPTER.md](./docs/CUSTOM_NLP_ADAPTER.md)).

## AI-Assisted Development Disclosure

Substantial portions of the engineering implementation, security auditing, benchmarking, automated test authoring, and documentation in this derivative project were performed with AI coding and review assistants under direct human maintainer direction, review, and manual acceptance testing. AI tools are not natural-person copyright holders (see [COPYRIGHT.md](./COPYRIGHT.md)). Substantive modifications and dates are recorded in [CHANGELOG.md](./CHANGELOG.md).
