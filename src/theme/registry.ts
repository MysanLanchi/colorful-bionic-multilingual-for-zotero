/**
 * Phase 3A — Theme Registry (Built-in Read-Only + Validated Custom Themes)
 *
 * Guarantees:
 * - Built-in themes are deeply frozen and cannot be mutated, renamed, or deleted.
 * - Custom modifications happen via clone/copy or sparse overrides.
 * - Theme IDs are stable and decoupled from `displayName`; renaming never breaks refs.
 * - Duplicate IDs are strictly rejected.
 * - A single corrupted custom theme is isolated with diagnostics and never crashes startup.
 */
import {
  createPlaceholderBuiltInThemes,
  type ThemeDefinition,
  type ThemePalette,
} from "./schema";
import { validateThemeDefinition } from "./validation";

function deepFreezeTheme(theme: ThemeDefinition): ThemeDefinition {
  const cloned: ThemeDefinition = {
    ...theme,
    light: Object.freeze({ ...theme.light }),
    dark: Object.freeze({ ...theme.dark }),
    categories: theme.categories
      ? Object.freeze(
          Object.fromEntries(
            Object.entries(theme.categories).map(([k, v]) => [
              k,
              Object.freeze({ ...v }),
            ]),
          ),
        )
      : Object.freeze({}),
    punctuation: theme.punctuation
      ? Object.freeze({ ...theme.punctuation })
      : Object.freeze({}),
    bionic: theme.bionic ? Object.freeze({ ...theme.bionic }) : Object.freeze({}),
  };
  return Object.freeze(cloned);
}

function cloneThemeMutable(theme: ThemeDefinition): ThemeDefinition {
  return {
    ...theme,
    light: { ...theme.light },
    dark: { ...theme.dark },
    categories: theme.categories
      ? Object.fromEntries(
          Object.entries(theme.categories).map(([k, v]) => [k, { ...v }]),
        )
      : {},
    punctuation: theme.punctuation ? { ...theme.punctuation } : {},
    bionic: theme.bionic ? { ...theme.bionic } : {},
  };
}

export interface RegistryMutationResult {
  ok: boolean;
  reason?:
    | "duplicate-id"
    | "built-in-readonly"
    | "not-found"
    | "invalid-theme"
    | "invalid-name";
  errors?: string[];
  warnings?: string[];
  theme?: ThemeDefinition;
}

export interface ThemeLookupResult {
  theme: ThemeDefinition;
  fellBack: boolean;
  warning: string | null;
}

export class ThemeRegistry {
  private readonly builtIns = new Map<string, ThemeDefinition>();
  private readonly customs = new Map<string, ThemeDefinition>();
  private readonly fallbackPalette: ThemePalette;
  public readonly diagnostics: string[] = [];

  constructor(
    initialCustomThemes: unknown[] = [],
    builtInThemes: readonly ThemeDefinition[] = createPlaceholderBuiltInThemes(),
  ) {
    for (const t of builtInThemes) {
      if (this.builtIns.has(t.id)) {
        this.diagnostics.push(`Duplicate built-in theme ID ignored: "${t.id}"`);
        continue;
      }
      this.builtIns.set(t.id, deepFreezeTheme(t));
    }

    const firstBuiltIn =
      this.builtIns.get("academic") ?? [...this.builtIns.values()][0];
    this.fallbackPalette = firstBuiltIn
      ? { ...firstBuiltIn.light }
      : {
          noun: "#5252FF",
          verb: "#FF5252",
          conjunction: "#FFA500",
          adjective: "#2E7D32",
          adverb: "#7B1FA2",
          punctuation: "#FF00FF",
        };

    // Isolate individual corrupt custom themes so startup always succeeds
    for (let i = 0; i < initialCustomThemes.length; i++) {
      const res = this.registerCustomTheme(initialCustomThemes[i]);
      if (!res.ok) {
        this.diagnostics.push(
          `Skipped invalid custom theme[${i}]: ${res.reason} (${(res.errors ?? []).join("; ")})`,
        );
      } else if (res.warnings?.length) {
        this.diagnostics.push(...res.warnings.map((w) => `custom[${i}]: ${w}`));
      }
    }
  }

  has(id: string): boolean {
    return this.builtIns.has(id) || this.customs.has(id);
  }

  isBuiltIn(id: string): boolean {
    return this.builtIns.has(id);
  }

  get(id: string): ThemeDefinition | null {
    const builtIn = this.builtIns.get(id);
    if (builtIn) return deepFreezeTheme(builtIn);
    const custom = this.customs.get(id);
    return custom ? deepFreezeTheme(custom) : null;
  }

  /**
   * Resolve a theme ID with safe fallback if missing or deleted.
   */
  resolveTheme(themeId: string, fallbackId = "academic"): ThemeLookupResult {
    const exact = this.get(themeId);
    if (exact) {
      return { theme: exact, fellBack: false, warning: null };
    }
    const fallback =
      this.get(fallbackId) ??
      this.get("academic") ??
      [...this.builtIns.values()][0];
    return {
      theme: deepFreezeTheme(fallback),
      fellBack: true,
      warning: `Theme "${themeId}" not found; safely fell back to "${fallback.id}".`,
    };
  }

  listAll(): ThemeDefinition[] {
    return [
      ...[...this.builtIns.values()].map(deepFreezeTheme),
      ...[...this.customs.values()].map(deepFreezeTheme),
    ];
  }

  listCustom(): ThemeDefinition[] {
    return [...this.customs.values()].map(deepFreezeTheme);
  }

  registerCustomTheme(raw: unknown): RegistryMutationResult {
    const res = validateThemeDefinition(raw, this.fallbackPalette);
    if (!res.ok || !res.value) {
      return {
        ok: false,
        reason: "invalid-theme",
        errors: res.errors,
        warnings: res.warnings,
      };
    }
    const theme: ThemeDefinition = { ...res.value, kind: "custom" };
    if (this.builtIns.has(theme.id)) {
      return {
        ok: false,
        reason: "built-in-readonly",
        errors: [`Cannot register custom theme using reserved built-in ID "${theme.id}"`],
      };
    }
    if (this.customs.has(theme.id)) {
      return {
        ok: false,
        reason: "duplicate-id",
        errors: [`Duplicate custom theme ID rejected: "${theme.id}"`],
      };
    }
    const frozen = deepFreezeTheme(theme);
    this.customs.set(theme.id, frozen);
    return { ok: true, theme: frozen, warnings: res.warnings };
  }

  cloneAsCustom(
    sourceThemeId: string,
    newId: string,
    newDisplayName: string,
  ): RegistryMutationResult {
    const src = this.get(sourceThemeId);
    if (!src) {
      return {
        ok: false,
        reason: "not-found",
        errors: [`Source theme "${sourceThemeId}" not found`],
      };
    }
    const draft = cloneThemeMutable(src);
    draft.id = newId;
    draft.displayName = newDisplayName;
    draft.kind = "custom";
    draft.paletteStatus = "custom";
    draft.version = 1;
    return this.registerCustomTheme(draft);
  }

  updateCustomTheme(themeId: string, rawNext: unknown): RegistryMutationResult {
    if (this.builtIns.has(themeId)) {
      return {
        ok: false,
        reason: "built-in-readonly",
        errors: [`Built-in theme "${themeId}" is read-only; clone it to customize`],
      };
    }
    if (!this.customs.has(themeId)) {
      return { ok: false, reason: "not-found", errors: [`Custom theme "${themeId}" not found`] };
    }
    const res = validateThemeDefinition(rawNext, this.fallbackPalette);
    if (!res.ok || !res.value) {
      return { ok: false, reason: "invalid-theme", errors: res.errors, warnings: res.warnings };
    }
    if (res.value.id !== themeId) {
      return {
        ok: false,
        reason: "invalid-theme",
        errors: [`Cannot change stable theme ID from "${themeId}" to "${res.value.id}" during update`],
      };
    }
    const frozen = deepFreezeTheme({ ...res.value, kind: "custom" });
    this.customs.set(themeId, frozen);
    return { ok: true, theme: frozen, warnings: res.warnings };
  }

  /**
   * Rename a custom theme's `displayName` WITHOUT modifying its stable `id`,
   * so all global, collection, and item references remain intact.
   */
  renameTheme(themeId: string, newDisplayName: string): RegistryMutationResult {
    if (this.builtIns.has(themeId)) {
      return {
        ok: false,
        reason: "built-in-readonly",
        errors: [`Built-in theme "${themeId}" cannot be renamed`],
      };
    }
    const existing = this.customs.get(themeId);
    if (!existing) {
      return { ok: false, reason: "not-found", errors: [`Custom theme "${themeId}" not found`] };
    }
    const trimmed = typeof newDisplayName === "string" ? newDisplayName.trim() : "";
    if (!trimmed) {
      return { ok: false, reason: "invalid-name", errors: ["Display name cannot be empty"] };
    }
    const renamed = deepFreezeTheme({ ...cloneThemeMutable(existing), displayName: trimmed });
    this.customs.set(themeId, renamed);
    return { ok: true, theme: renamed };
  }

  deleteCustomTheme(themeId: string): RegistryMutationResult {
    if (this.builtIns.has(themeId)) {
      return {
        ok: false,
        reason: "built-in-readonly",
        errors: [`Built-in theme "${themeId}" cannot be deleted`],
      };
    }
    if (!this.customs.has(themeId)) {
      return { ok: false, reason: "not-found", errors: [`Custom theme "${themeId}" not found`] };
    }
    this.customs.delete(themeId);
    return { ok: true };
  }
}

export interface ThemeReferenceReport {
  themeId: string;
  globalUses: boolean;
  collectionKeys: string[];
  itemKeys: string[];
  totalCount: number;
}

export function findThemeReferences(
  state: {
    global: { themeId?: string };
    collections: Record<string, { themeId?: string }>;
    items: Record<string, { themeId?: string }>;
  },
  themeId: string,
): ThemeReferenceReport {
  const globalUses = state.global.themeId === themeId;
  const collectionKeys = Object.keys(state.collections).filter(
    (k) => state.collections[k]?.themeId === themeId,
  );
  const itemKeys = Object.keys(state.items).filter(
    (k) => state.items[k]?.themeId === themeId,
  );
  return {
    themeId,
    globalUses,
    collectionKeys,
    itemKeys,
    totalCount: (globalUses ? 1 : 0) + collectionKeys.length + itemKeys.length,
  };
}

export type DeleteThemeReferencePolicy =
  | { mode: "clear-refs" }
  | { mode: "replace-with"; replacementThemeId: string };

/**
 * Safely delete a custom theme AND resolve all known references according to the
 * operator-selected policy. Never leaves dangling unresolvable themeId pointers.
 */
export function deleteCustomThemeWithPolicy(
  state: {
    global: { themeId: string };
    collections: Record<string, { themeId?: string }>;
    items: Record<string, { themeId?: string }>;
    customThemes: ThemeDefinition[];
  },
  registry: ThemeRegistry,
  themeId: string,
  policy: DeleteThemeReferencePolicy,
): RegistryMutationResult & { affected?: ThemeReferenceReport } {
  if (registry.isBuiltIn(themeId)) {
    return {
      ok: false,
      reason: "built-in-readonly",
      errors: [`Built-in theme "${themeId}" cannot be deleted`],
    };
  }
  if (!registry.has(themeId)) {
    return { ok: false, reason: "not-found", errors: [`Custom theme "${themeId}" not found`] };
  }
  if (policy.mode === "replace-with") {
    if (policy.replacementThemeId === themeId || !registry.has(policy.replacementThemeId)) {
      return {
        ok: false,
        reason: "invalid-theme",
        errors: [`Invalid replacement theme "${policy.replacementThemeId}"`],
      };
    }
  }
  const affected = findThemeReferences(state, themeId);
  const del = registry.deleteCustomTheme(themeId);
  if (!del.ok) return del;

  if (affected.globalUses) {
    state.global.themeId =
      policy.mode === "replace-with" ? policy.replacementThemeId : "academic";
  }
  for (const ck of affected.collectionKeys) {
    if (policy.mode === "replace-with") {
      state.collections[ck].themeId = policy.replacementThemeId;
    } else {
      delete state.collections[ck].themeId;
      if (Object.keys(state.collections[ck]).length === 0) {
        delete state.collections[ck];
      }
    }
  }
  for (const ik of affected.itemKeys) {
    if (policy.mode === "replace-with") {
      state.items[ik].themeId = policy.replacementThemeId;
    } else {
      delete state.items[ik].themeId;
      if (Object.keys(state.items[ik]).length === 0) {
        delete state.items[ik];
      }
    }
  }
  state.customThemes = registry.listCustom();
  return { ok: true, affected };
}

/**
 * Generate a unique custom theme ID when importing/creating conflicts with an existing ID.
 */
export function generateUniqueThemeId(registry: ThemeRegistry, baseId: string): string {
  const sanitized = baseId
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 48) || "custom-theme";
  if (!registry.has(sanitized)) return sanitized;
  let i = 2;
  while (registry.has(`${sanitized}-${i}`)) {
    i++;
  }
  return `${sanitized}-${i}`;
}
