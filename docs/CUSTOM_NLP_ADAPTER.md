# Custom NLP Adapter Developer Guide

**Colorful-Bionic Multilingual** separates language-specific POS tagging from PDF rendering and theming through the `LanguageAdapter` interface (`src/nlp/types.ts`).

> **Users vs. Developers:**
> - **End users** get English (`compromise@14.22.1`, `MIT`) and German (`de-compromise@0.2.0`, `MIT`) out of the box—no model files or extra setup required. **End users cannot import arbitrary model files at runtime.**
> - **Developers** can replace or extend the German engine at the **source-code level** by implementing `LanguageAdapter`, wiring it via `createGermanAdapter`, and rebuilding the `.xpi`.
>
> This release intentionally includes **no** model-management GUI, **no** dynamic model loader, **no** training platform, and **no** runtime script loading.

---

## 1. Interface Contract (`src/nlp/types.ts`)

All adapters must be pure JavaScript/TypeScript with **zero Node.js-only runtime dependencies** (target: Zotero 10 / Gecko `140` sandbox).

```ts
export type SupportedLanguageCode = "en" | "de";

export type VisualPosCategory =
  | "noun"
  | "verb"
  | "conjunction"
  | "adjective"
  | "adverb"
  | "punctuation"
  | "other";

export interface LinguisticTokenResult {
  text: string;
  start: number; // Inclusive 0-based UTF-16 code-unit start offset
  end: number;   // Exclusive 0-based UTF-16 code-unit end offset
  linguisticTag: string;
  visualCategory: VisualPosCategory;
  isSeparableParticle: boolean;
  confidence?: number;
}

export interface LanguageAdapter {
  readonly adapterId: string;
  readonly language: SupportedLanguageCode;
  readonly modelVersion: string;

  init(): Promise<void>;
  isReady(): boolean;

  classifySentence(
    sentence: string,
    options?: LanguageAdapterClassifyOptions,
  ): LinguisticTokenResult[];

  classifySentenceAsync(
    sentence: string,
    options?: LanguageAdapterClassifyOptions,
  ): Promise<LinguisticTokenResult[]>;

  dispose(): void;
  getHealth(): LanguageAdapterHealth;
}
```

### Input / Output Invariants
1. **Exact UTF-16 Character Offsets:** Every returned token must satisfy `sentence.slice(token.start, token.end) === token.text`. Never mutate, normalize away, or reorder characters when computing offsets, and never guess repeated-word positions with `String.prototype.indexOf`.
2. **UTF-16 Code-Unit Indexing:** JavaScript strings and PDF.js `PageTextPlan` spans use UTF-16 code units (`str.length`, `str.slice`). Multi-byte Unicode letters (`ä`, `ö`, `ü`, `ß`, accents) and surrogate pairs must keep exact UTF-16 indices.
3. **Closed Visual Category Set:** Map language-specific tags exclusively onto `"noun" | "verb" | "conjunction" | "adjective" | "adverb" | "punctuation" | "other"`. Keep `"other"` for neutral tokens (determiners, pronouns, prepositions, numerals, symbols).

---

## 2. POS-to-Visual Mapping & Separable Verbs

The default visual mapping policy (`src/nlp/german/visualMapping.ts` and `src/nlp/german/deCompromiseAdapter.ts`) follows these conventions:

| Linguistic Category | `visualCategory` | Notes |
| --- | --- | --- |
| Nouns / Proper nouns / Compounds | `"noun"` | Includes long and hyphenated German compounds |
| Verbs / Auxiliaries / Modals / Participles | `"verb"` | Check separable particles explicitly |
| Confirmed separable verb particles (`PTKVZ`) | `"verb"` | Set `isSeparableParticle: true` and `linguisticTag: "PTKVZ"` |
| Coordinating & subordinating conjunctions | `"conjunction"` | Discourse adverbs stay `"adverb"` unless `discourseConnectivesAsConjunction` is enabled |
| Adjectives | `"adjective"` | Attributive and predicative adjectives |
| Adverbs | `"adverb"` | Excludes confirmed `PTKVZ` particles |
| Sentence punctuation (`, ; . ? ! ， ； 。 ？ ！`) | `"punctuation"` | Other symbols (e.g. `§`, parentheses, dashes) stay `"other"` |
| Pronouns, determiners, prepositions, numbers, dates | `"other"` | Check `Pronoun` **before** `Noun` when an engine emits hierarchical tags |

---

## 3. Lifecycle: Initialization, Caching & Disposal

- **Lazy Initialization (`init()`):** `LanguageRuntimeManager` calls `init()` only when a PDF resolves to German (`effectiveLanguage === "de"`). Pure English reading never initializes the German adapter.
- **Caching:** Reuse `BoundedCache` (`src/utils/boundedCache.ts`) to store **position-free labels** keyed by `(language, adapterId, modelVersion, policyFlags, tokenForms)`. Re-project fresh `{ text, start, end }` offsets onto the original input string on every call so whitespace variations never collide.
- **Resource Release (`dispose()`):** Clear internal caches, mark the adapter `"disposed"`, release any memory or model leases, and ensure `isReady()` returns `false`. A disposed adapter must never reactivate or classify stale text.
- **Health Diagnostics (`getHealth()`):** Report `adapterId`, `language`, `modelVersion`, `status` (`"uninitialized" | "loading" | "ready" | "failed" | "disposed"`), `ready`, `failed`, optional `lastError` / `initLatencyMs`, and cache counters.

---

## 4. Error Handling & Native Rendering Fallback

- `classifySentence()` and `classifySentenceAsync()` must **never throw** into PDF rendering callers.
- On initialization failure, mark `status = "failed"`, record `lastError`, and return `[]` safely.
- When an adapter returns `[]`, Zotero automatically renders the German PDF using **native PDF.js rendering** (uncolored, unmodified text) without affecting English PDFs or crashing the Reader tab.

---

## 5. Minimal Custom Adapter Example

```ts
import { BoundedCache } from "../../utils/boundedCache";
import type {
  LanguageAdapter,
  LanguageAdapterClassifyOptions,
  LanguageAdapterHealth,
  LanguageAdapterStatus,
  LinguisticTokenResult,
  PositionFreeTokenLabel,
} from "../types";
import { tokenizeGermanSurface } from "./tokenizer";
import { GERMAN_PUNCT_HIGHLIGHT } from "./visualMapping";

export class MyCustomGermanAdapter implements LanguageAdapter {
  readonly adapterId = "my-custom-german";
  readonly language = "de" as const;
  readonly modelVersion = "1.0.0";

  private readonly cache = new BoundedCache<string, readonly PositionFreeTokenLabel[]>(512);
  private status: LanguageAdapterStatus = "uninitialized";
  private lastError?: string;

  async init(): Promise<void> {
    if (this.status === "disposed") {
      throw new Error("Adapter has been disposed");
    }
    try {
      // Initialize your rule engine or load bundled/self-trained weights here.
      this.status = "ready";
      this.lastError = undefined;
    } catch (err) {
      this.status = "failed";
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  isReady(): boolean {
    return this.status === "ready";
  }

  classifySentence(
    sentence: string,
    _options: LanguageAdapterClassifyOptions = {},
  ): LinguisticTokenResult[] {
    if (!this.isReady()) return [];
    try {
      const tokens = tokenizeGermanSurface(sentence);
      if (tokens.length === 0) return [];
      const key = `${this.language}:${this.adapterId}:${this.modelVersion}:${tokens.map((t) => t.text).join("\u001F")}`;

      let labels = this.cache.get(key);
      if (!labels) {
        labels = tokens.map((tok) => ({
          linguisticTag: GERMAN_PUNCT_HIGHLIGHT.has(tok.text) ? "PUNCT" : "X",
          visualCategory: GERMAN_PUNCT_HIGHLIGHT.has(tok.text) ? "punctuation" : "other",
          isSeparableParticle: false,
        }));
        this.cache.set(key, labels);
      }

      return tokens.map((tok, i) => ({
        text: tok.text,
        start: tok.start,
        end: tok.end,
        linguisticTag: labels![i].linguisticTag,
        visualCategory: labels![i].visualCategory,
        isSeparableParticle: labels![i].isSeparableParticle,
      }));
    } catch (err) {
      this.status = "failed";
      this.lastError = err instanceof Error ? err.message : String(err);
      return [];
    }
  }

  async classifySentenceAsync(
    sentence: string,
    options?: LanguageAdapterClassifyOptions,
  ): Promise<LinguisticTokenResult[]> {
    if (this.status === "disposed" || this.status === "failed") return [];
    if (!this.isReady()) {
      try {
        await this.init();
      } catch {
        return [];
      }
    }
    return this.classifySentence(sentence, options);
  }

  dispose(): void {
    this.status = "disposed";
    this.cache.clear();
  }

  getHealth(): LanguageAdapterHealth {
    return {
      adapterId: this.adapterId,
      language: this.language,
      modelVersion: this.modelVersion,
      status: this.status,
      ready: this.isReady(),
      failed: this.status === "failed",
      lastError: this.lastError,
      cache: this.cache.getStats(),
    };
  }
}
```

---

## 6. Wiring via `createGermanAdapter`

Pass your factory into `LanguageRuntimeManager` (`src/modules/languageRuntime.ts`):

```ts
import { LanguageRuntimeManager } from "./modules/languageRuntime";
import { MyCustomGermanAdapter } from "./nlp/german/myCustomGermanAdapter";

const runtime = new LanguageRuntimeManager({
  createGermanAdapter: () => new MyCustomGermanAdapter(),
});
```

To replace the default engine globally, instantiate your adapter inside `LanguageRuntimeManager`'s constructor fallback where `new DeCompromiseGermanAdapter()` is currently created.

---

## 7. Testing & Rebuilding the XPI

After replacing or modifying an adapter, run the full verification workflow:

```bash
npx tsc --noEmit
npm run build
npm test
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) npm run build:public
```

- Confirm `src/reader/pdf.js` retains the unique owner ID `colorful-bionic-multilingual:showText:v1`.
- Confirm all 4 license/notice files (`LICENSE`, `NOTICE.md`, `COPYRIGHT.md`, `THIRD_PARTY_LICENSES.md`) remain inside the rebuilt `.xpi`.
- If your custom adapter introduces new npm packages, update `THIRD_PARTY_LICENSES.md` with their verbatim copyright notices and full license texts.
- Verify the rebuilt `.xpi` inside an isolated Zotero 10 profile before regular use.

---

## 8. Licensing Responsibility for Custom Models & Corpora

The optional `src/nlp/german/perceptronTagger.ts` and `src/nlp/german/modelLoader.ts` modules remain in the repository strictly as pure-TypeScript utilities for developers who choose to compile their own engine from source.

**You are solely responsible** for verifying the copyright and license compatibility of any custom model weights, lexicons, or training corpora (for example, `CC BY-SA 4.0` or non-commercial `-NC` datasets) before distributing derivative builds under `AGPL-3.0-or-later`.
