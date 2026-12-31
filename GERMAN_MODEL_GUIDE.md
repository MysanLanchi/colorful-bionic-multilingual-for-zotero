# German Language Support & Developer Extension Guide

## 1. Out-of-the-Box German Engine (`de-compromise@0.2.0`)

Starting with **`1.2.0`** (Phase 6B), **Colorful-Bionic Multilingual** ships **`de-compromise@0.2.0`** (`MIT`, Spencer Kelly) through `DeCompromiseGermanAdapter` (`src/nlp/german/deCompromiseAdapter.ts`) as the default German POS engine:

- **100% Offline & Out of the Box:** Both English (`compromise@14.22.1`) and German (`de-compromise@0.2.0`) work immediately after installing the `.xpi` — no model download, no Python runtime, no external API, and no runtime model-import UI.
- **Clean Licensing:** `de-compromise@0.2.0` is `MIT`-licensed and fully compatible with `AGPL-3.0-or-later`. Statistical weights trained on `CC BY-SA 4.0` treebanks (`UD_German-GSD`) remain strictly excluded.
- **Exact Character Span Integrity:** `tokenizeGermanSurface()` anchors every returned token offset so `sentence.slice(t.start, t.end) === t.text` across umlauts, `ß`, quotes, compounds, tabs/newlines, and repeated words.
- **Zero Impact on English:** English continues to use `compromise@14.22.1` unchanged, and pure English reading never initializes the German adapter.

---

## 2. Known Limitations of Rule-Based `de-compromise@0.2.0` (Honest Report)

Compared with a supervised statistical German POS tagger, rule-based `de-compromise@0.2.0` handles core academic German prose well (nouns, long/hyphenated compounds, verbs, auxiliaries, adjectives, adverbs, conjunctions, and common separated particles such as `an`, `ein`, `auf`, `zurück`), with these observed limitations (intentionally **not** patched by hardcoding test sentences):

| Phenomenon | Example | Observed `de-compromise@0.2.0` Tag | Mapped Category |
| --- | --- | --- | --- |
| Multi-part correlative conjunction | `Sowohl` in `Sowohl die Theorie als auch ...` | `Noun` | `noun` |
| Rare/idiomatic separable particle | `fehl` in `schlägt fehl` | `Adverb` | `adverb` (not `PTKVZ`/`verb`) |
| Adverbial present participle | `anschließend` | `Verb`, `Participle`, `PresentTense` | `verb` |
| Temporal adverbs | `heute`, `morgen` | `Date` | `other` |
| Legal symbol `§` | `§ 12 Abs. 3` | `Adverb` (raw) | Guarded to `PUNCT` / `other` by punctuation rule |

---

## 3. Custom Engines for Developers (Source-Level Only)

The public edition intentionally does **not** include a runtime model-import GUI, weight downloader, training scripts, or dynamic code loading.

Developers who wish to integrate a self-trained model or another German NLP engine can implement the `LanguageAdapter` interface (`src/nlp/types.ts`), pass it to `LanguageRuntimeManager` via `createGermanAdapter`, and rebuild from source. See [docs/CUSTOM_NLP_ADAPTER.md](./docs/CUSTOM_NLP_ADAPTER.md) for the minimal interface specification and example.

The optional `src/nlp/german/perceptronTagger.ts` and `src/nlp/german/modelLoader.ts` modules remain in the repository strictly as pure-TypeScript developer utilities (with zero hardcoded private paths or frozen SHA-256 locks).
