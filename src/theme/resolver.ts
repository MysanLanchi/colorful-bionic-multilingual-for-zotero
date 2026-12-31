/**
 * Phase 3A–3C — Pure Recursive Theme Configuration Resolution Engine
 *
 * Strictly read-only, deterministic, and decoupled from NLP, PDF glyph mapping,
 * Canvas rendering, and UI.
 *
 * Resolution order (Phase 3C):
 *   Global → Root ancestor → Intermediate ancestors → Opening collection → Attachment
 *
 * Sparse semantics:
 *  - `undefined` means inherit from parent scope
 *  - explicit `false` and explicit `0` are preserved and override parent scopes
 *  - Theme Selection Boundary enforced at EVERY layer:
 *      When a layer specifies a valid `themeId`, that layer's theme becomes the
 *      new visual baseline and parent visual overrides DO NOT bleed across it.
 *  - Non-visual `masterEnabled` resolves independently across all layers.
 *  - Zero implicit writes on read.
 */
import {
  DEFAULT_BIONIC_RATIO,
  POS_CATEGORIES,
  type CollectionChainNode,
  type CollectionThemeOverride,
  type ConfigurationProvenance,
  type EffectiveThemeConfig,
  type FieldProvenanceDetail,
  type GlobalThemeConfig,
  type ItemThemeOverride,
  type OpeningCollectionContext,
  type PosCategory,
  type ProvenanceSource,
  type ReaderAppearance,
  type ResolvedPosCategoryConfig,
  type ThemePalette,
  type ThemeScopeOverride,
} from "./schema";
import { ThemeRegistry } from "./registry";
import { normalizeThemeHexColor, validateBionicRatio } from "./validation";

const PRODUCT_DEFAULT_MASTER_ENABLED = true;
const PRODUCT_DEFAULT_CATEGORY_ENABLED = false;
const PRODUCT_DEFAULT_PUNCTUATION_ENABLED = false;
const PRODUCT_DEFAULT_PUNCTUATION_BOLD = false;

export interface ResolveThemeInput {
  registry: ThemeRegistry;
  globalConfig: GlobalThemeConfig;
  openingContext?: OpeningCollectionContext | null;
  /**
   * Optional pre-resolved recursive collection chain ordered:
   *   [rootAncestor, ..., immediateParent, openingCollection]
   * When omitted, falls back cleanly to single `openingContext` lookup.
   */
  collectionChain?: CollectionChainNode[];
  collectionOverrides?: Readonly<Record<string, CollectionThemeOverride>>;
  itemOverride?: ItemThemeOverride | null;
  /**
   * Actual PDF Reader appearance state (`"light" | "dark"`).
   * NEVER inferred from OS dark mode; invalid/missing values fall back safely to `"light"`.
   */
  readerAppearance: unknown;
  /**
   * Optional runtime check verifying that `openingContext` still refers to an existing
   * collection in the target library (handles deleted collections cleanly).
   */
  isCollectionValid?: (ctx: OpeningCollectionContext) => boolean;
}

interface LayerEntry {
  source: ProvenanceSource;
  sourceContextKey: string | null;
  sourceLabel: string | null;
  viaManualContext: boolean;
  ov: ThemeScopeOverride;
}

function makeDetail(
  source: ProvenanceSource,
  layer?: { sourceContextKey: string | null; sourceLabel: string | null; viaManualContext: boolean },
): FieldProvenanceDetail {
  return {
    source,
    sourceContextKey: layer?.sourceContextKey ?? null,
    sourceLabel: layer?.sourceLabel ?? null,
    viaManualContext: Boolean(layer?.viaManualContext),
  };
}

function pickSparseBoolean(
  layers: Array<{
    source: ProvenanceSource;
    sourceContextKey?: string | null;
    sourceLabel?: string | null;
    viaManualContext?: boolean;
    value: boolean | undefined;
  }>,
  fallback: boolean,
): { value: boolean; source: ProvenanceSource; detail: FieldProvenanceDetail } {
  for (const layer of layers) {
    if (typeof layer.value === "boolean") {
      return {
        value: layer.value,
        source: layer.source,
        detail: makeDetail(layer.source, {
          sourceContextKey: layer.sourceContextKey ?? null,
          sourceLabel: layer.sourceLabel ?? null,
          viaManualContext: Boolean(layer.viaManualContext),
        }),
      };
    }
  }
  return {
    value: fallback,
    source: "built-in-default",
    detail: makeDetail("built-in-default"),
  };
}

function pickSparseColor(
  layers: Array<{
    source: ProvenanceSource;
    sourceContextKey?: string | null;
    sourceLabel?: string | null;
    viaManualContext?: boolean;
    value: unknown;
  }>,
  fallback: string,
  warnings: string[],
  fieldLabel: string,
): { value: string; source: ProvenanceSource; detail: FieldProvenanceDetail } {
  for (const layer of layers) {
    if (layer.value === undefined) continue;
    const norm = normalizeThemeHexColor(layer.value);
    if (norm) {
      return {
        value: norm,
        source: layer.source,
        detail: makeDetail(layer.source, {
          sourceContextKey: layer.sourceContextKey ?? null,
          sourceLabel: layer.sourceLabel ?? null,
          viaManualContext: Boolean(layer.viaManualContext),
        }),
      };
    }
    warnings.push(
      `Invalid color override at "${layer.source}" for "${fieldLabel}" (${String(layer.value)}); continuing inheritance.`,
    );
  }
  return { value: fallback, source: "fallback", detail: makeDetail("fallback") };
}

/**
 * Resolve effective theme configuration purely without mutating inputs or writing storage.
 */
export function resolveEffectiveThemeConfig(
  input: ResolveThemeInput,
): EffectiveThemeConfig {
  const warnings: string[] = [];

  // 1. Reader appearance (strictly from PDF Reader state; never from OS)
  let appearance: ReaderAppearance = "light";
  let appearanceProv: "reader" | "fallback" = "reader";
  if (input.readerAppearance === "light" || input.readerAppearance === "dark") {
    appearance = input.readerAppearance;
  } else {
    appearance = "light";
    appearanceProv = "fallback";
    warnings.push(
      `Invalid or missing PDF Reader appearance "${String(input.readerAppearance)}"; fell back to "light".`,
    );
  }

  // 2. Build ordered collection layer stack (Root → ... → Opening collection)
  const viaManual = input.openingContext?.source === "manual";
  let appliedCollectionContextKey: string | null = null;
  const collectionLayers: LayerEntry[] = [];
  const collectionChainKeys: string[] = [];

  const contextValid = input.openingContext
    ? input.isCollectionValid
      ? input.isCollectionValid(input.openingContext)
      : true
    : false;

  if (input.openingContext && !contextValid) {
    warnings.push(
      `Opening collection context "${input.openingContext.contextKey}" is invalid or deleted; falling back to global.`,
    );
  } else if (input.collectionChain && input.collectionChain.length > 0) {
    // Guard against duplicate keys in caller-supplied chains
    const seen = new Set<string>();
    for (const node of input.collectionChain) {
      if (seen.has(node.contextKey)) {
        warnings.push(`Duplicate collection key in chain ignored: "${node.contextKey}"`);
        continue;
      }
      seen.add(node.contextKey);
      collectionChainKeys.push(node.contextKey);
      if (node.isOpeningCollection) {
        appliedCollectionContextKey = node.contextKey;
      }
      const ov =
        node.override ??
        (input.collectionOverrides &&
        Object.prototype.hasOwnProperty.call(input.collectionOverrides, node.contextKey)
          ? input.collectionOverrides[node.contextKey]
          : null);
      if (ov) {
        collectionLayers.push({
          source: node.isOpeningCollection ? "collection" : "parent-collection",
          sourceContextKey: node.contextKey,
          sourceLabel: node.displayName ?? node.collectionKey,
          viaManualContext: viaManual,
          ov,
        });
      }
    }
    if (!appliedCollectionContextKey && input.openingContext) {
      appliedCollectionContextKey = input.openingContext.contextKey;
    }
  } else if (input.openingContext && contextValid) {
    collectionChainKeys.push(input.openingContext.contextKey);
    if (
      input.collectionOverrides &&
      Object.prototype.hasOwnProperty.call(
        input.collectionOverrides,
        input.openingContext.contextKey,
      )
    ) {
      const ov = input.collectionOverrides[input.openingContext.contextKey];
      if (ov) {
        collectionLayers.push({
          source: "collection",
          sourceContextKey: input.openingContext.contextKey,
          sourceLabel:
            input.openingContext.displayName ?? input.openingContext.collectionKey,
          viaManualContext: viaManual,
          ov,
        });
        appliedCollectionContextKey = input.openingContext.contextKey;
      }
    }
  }

  const g = input.globalConfig;
  const it = input.itemOverride ?? null;

  const fullLayerStack: LayerEntry[] = [
    {
      source: "global",
      sourceContextKey: null,
      sourceLabel: "Global default",
      viaManualContext: false,
      ov: g,
    },
    ...collectionLayers,
    ...(it
      ? [
          {
            source: "item" as const,
            sourceContextKey: null,
            sourceLabel: "This PDF",
            viaManualContext: false,
            ov: it,
          },
        ]
      : []),
  ];

  // 3. Resolve Theme ID & Theme Selection Boundary at EVERY layer!
  const globalLookup = input.registry.resolveTheme(g.themeId, "academic");
  if (globalLookup.fellBack && globalLookup.warning) {
    warnings.push(globalLookup.warning);
  }

  let theme = globalLookup.theme;
  let themeIdProv: ProvenanceSource = globalLookup.fellBack ? "fallback" : "global";
  let themeSourceContextKey: string | null = null;
  let themeSourceLabel: string | null = globalLookup.fellBack ? null : "Global default";
  let themeViaManualContext = false;
  let visualLayerStack: LayerEntry[] = [fullLayerStack[0]];

  for (let i = 1; i < fullLayerStack.length; i++) {
    const layer = fullLayerStack[i];
    const requestedThemeId =
      layer.ov.themeId !== undefined &&
      typeof layer.ov.themeId === "string" &&
      layer.ov.themeId.trim()
        ? layer.ov.themeId.trim()
        : null;

    if (requestedThemeId) {
      const exact = input.registry.get(requestedThemeId);
      if (exact) {
        theme = exact;
        themeIdProv = layer.source;
        themeSourceContextKey = layer.sourceContextKey;
        themeSourceLabel = layer.sourceLabel;
        themeViaManualContext = layer.viaManualContext;
        // Theme Selection Boundary: reset visual stack to start at THIS layer!
        visualLayerStack = [layer];
      } else {
        themeIdProv = "fallback";
        warnings.push(
          `Theme "${requestedThemeId}" at "${layer.source}" (${layer.sourceLabel ?? "unknown"}) not found; keeping parent effective theme "${theme.id}".`,
        );
        visualLayerStack.push(layer);
      }
    } else {
      visualLayerStack.push(layer);
    }
  }

  // Highest priority first for visual lookups
  const visualPriorityLayers = [...visualLayerStack].reverse();
  const allPriorityLayers = [...fullLayerStack].reverse();
  const otherAppearance: ReaderAppearance = appearance === "dark" ? "light" : "dark";
  const basePalette: ThemePalette =
    appearance === "dark" ? { ...theme.dark } : { ...theme.light };
  const oppositePalette: ThemePalette =
    otherAppearance === "dark" ? theme.dark : theme.light;

  // 4. Non-visual master enable switch (independent of theme selection boundary!)
  const masterRes = pickSparseBoolean(
    allPriorityLayers.map((l) => ({
      source: l.source,
      sourceContextKey: l.sourceContextKey,
      sourceLabel: l.sourceLabel,
      viaManualContext: l.viaManualContext,
      value: l.ov.masterEnabled,
    })),
    PRODUCT_DEFAULT_MASTER_ENABLED,
  );

  // 5. Bionic ratio (explicit 0 MUST override theme/parent and enable color-only mode!)
  let bionicRatio = DEFAULT_BIONIC_RATIO;
  let bionicRatioProv: ProvenanceSource = "built-in-default";
  let bionicRatioDetail = makeDetail("built-in-default");
  const ratioLayers: Array<{
    source: ProvenanceSource;
    sourceContextKey: string | null;
    sourceLabel: string | null;
    viaManualContext: boolean;
    value: unknown;
  }> = [
    ...visualPriorityLayers.map((l) => ({
      source: l.source,
      sourceContextKey: l.sourceContextKey,
      sourceLabel: l.sourceLabel,
      viaManualContext: l.viaManualContext,
      value: l.ov.bionic?.ratio,
    })),
    {
      source: "theme",
      sourceContextKey: themeSourceContextKey,
      sourceLabel: theme.displayName,
      viaManualContext: themeViaManualContext,
      value: theme.bionic?.ratio,
    },
  ];
  for (const layer of ratioLayers) {
    if (layer.value === undefined) continue;
    const vr = validateBionicRatio(layer.value);
    if (vr.ok && vr.value !== undefined) {
      bionicRatio = vr.value;
      bionicRatioProv = layer.source;
      bionicRatioDetail = makeDetail(layer.source, layer);
      break;
    }
    warnings.push(
      `Invalid bionic ratio at "${layer.source}" (${String(layer.value)}); continuing inheritance.`,
    );
  }
  const colorOnlyMode = bionicRatio === 0;

  // 6. Per-POS category resolution + product semantics
  const categories = {} as Record<PosCategory, ResolvedPosCategoryConfig>;
  const categoryProv = {} as ConfigurationProvenance["categories"];
  const effectivePalette = { ...basePalette };

  for (const cat of POS_CATEGORIES) {
    const enabledRes = pickSparseBoolean(
      [
        ...visualPriorityLayers.map((l) => ({
          source: l.source,
          sourceContextKey: l.sourceContextKey,
          sourceLabel: l.sourceLabel,
          viaManualContext: l.viaManualContext,
          value: l.ov.categories?.[cat]?.enabled,
        })),
        {
          source: "theme",
          sourceContextKey: themeSourceContextKey,
          sourceLabel: theme.displayName,
          viaManualContext: themeViaManualContext,
          value: theme.categories?.[cat]?.enabled,
        },
      ],
      PRODUCT_DEFAULT_CATEGORY_ENABLED,
    );

    const colorRes = pickSparseColor(
      [
        ...visualPriorityLayers.map((l) => ({
          source: l.source,
          sourceContextKey: l.sourceContextKey,
          sourceLabel: l.sourceLabel,
          viaManualContext: l.viaManualContext,
          value: l.ov[appearance]?.[cat],
        })),
        {
          source: "theme",
          sourceContextKey: themeSourceContextKey,
          sourceLabel: theme.displayName,
          viaManualContext: themeViaManualContext,
          value: basePalette[cat],
        },
        {
          source: "fallback",
          sourceContextKey: null,
          sourceLabel: theme.displayName,
          viaManualContext: false,
          value: oppositePalette[cat],
        },
      ],
      basePalette[cat],
      warnings,
      `${appearance}.${cat}`,
    );

    effectivePalette[cat] = colorRes.value;
    categories[cat] = {
      enabled: enabledRes.value,
      // Product rule §1.1: coloring off OR ratio===0 OR masterEnabled===false -> bionic bold OFF
      effectiveBionicEnabled:
        masterRes.value && enabledRes.value && !colorOnlyMode,
      preserveOriginalPdfStyle: !masterRes.value || !enabledRes.value,
      color: colorRes.value,
      renderPhase: "active",
    };
    categoryProv[cat] = {
      enabled: enabledRes.source,
      color: colorRes.source,
      enabledDetail: enabledRes.detail,
      colorDetail: colorRes.detail,
    };
  }

  // 7. Independent punctuation resolution (NEVER participates in word bionic bolding).
  //    Within every scope, appearance-specific palette (`light`/`dark`) takes precedence over
  //    generic `punctuation.color`.
  const punctEnabledRes = pickSparseBoolean(
    [
      ...visualPriorityLayers.map((l) => ({
        source: l.source,
        sourceContextKey: l.sourceContextKey,
        sourceLabel: l.sourceLabel,
        viaManualContext: l.viaManualContext,
        value: l.ov.punctuation?.enabled,
      })),
      {
        source: "theme",
        sourceContextKey: themeSourceContextKey,
        sourceLabel: theme.displayName,
        viaManualContext: themeViaManualContext,
        value: theme.punctuation?.enabled,
      },
    ],
    PRODUCT_DEFAULT_PUNCTUATION_ENABLED,
  );
  const punctBoldRes = pickSparseBoolean(
    [
      ...visualPriorityLayers.map((l) => ({
        source: l.source,
        sourceContextKey: l.sourceContextKey,
        sourceLabel: l.sourceLabel,
        viaManualContext: l.viaManualContext,
        value: l.ov.punctuation?.bold,
      })),
      {
        source: "theme",
        sourceContextKey: themeSourceContextKey,
        sourceLabel: theme.displayName,
        viaManualContext: themeViaManualContext,
        value: theme.punctuation?.bold,
      },
    ],
    PRODUCT_DEFAULT_PUNCTUATION_BOLD,
  );

  const punctColorLayers: Array<{
    source: ProvenanceSource;
    sourceContextKey: string | null;
    sourceLabel: string | null;
    viaManualContext: boolean;
    value: unknown;
  }> = [];
  for (const l of visualPriorityLayers) {
    punctColorLayers.push({
      source: l.source,
      sourceContextKey: l.sourceContextKey,
      sourceLabel: l.sourceLabel,
      viaManualContext: l.viaManualContext,
      value: l.ov[appearance]?.punctuation,
    });
    punctColorLayers.push({
      source: l.source,
      sourceContextKey: l.sourceContextKey,
      sourceLabel: l.sourceLabel,
      viaManualContext: l.viaManualContext,
      value: l.ov.punctuation?.color,
    });
  }
  punctColorLayers.push({
    source: "theme",
    sourceContextKey: themeSourceContextKey,
    sourceLabel: theme.displayName,
    viaManualContext: themeViaManualContext,
    value: basePalette.punctuation,
  });
  punctColorLayers.push({
    source: "theme",
    sourceContextKey: themeSourceContextKey,
    sourceLabel: theme.displayName,
    viaManualContext: themeViaManualContext,
    value: theme.punctuation?.color,
  });
  punctColorLayers.push({
    source: "fallback",
    sourceContextKey: null,
    sourceLabel: theme.displayName,
    viaManualContext: false,
    value: oppositePalette.punctuation,
  });

  const punctColorRes = pickSparseColor(
    punctColorLayers,
    basePalette.punctuation,
    warnings,
    `${appearance}.punctuation`,
  );
  effectivePalette.punctuation = punctColorRes.value;

  return {
    themeId: theme.id,
    themeDisplayName: theme.displayName,
    themeKind: theme.kind,
    paletteStatus: theme.paletteStatus,
    appearance,
    masterEnabled: masterRes.value,
    palette: effectivePalette,
    categories,
    punctuation: {
      enabled: punctEnabledRes.value,
      bold: punctEnabledRes.value ? punctBoldRes.value : false,
      color: punctColorRes.value,
      participatesInWordBionic: false,
    },
    bionic: {
      ratio: bionicRatio,
      colorOnlyMode,
    },
    provenance: {
      themeId: themeIdProv,
      themeSourceContextKey,
      themeSourceLabel,
      themeViaManualContext,
      appearance: appearanceProv,
      masterEnabled: masterRes.source,
      bionicRatio: bionicRatioProv,
      bionicRatioDetail,
      categories: categoryProv,
      punctuation: {
        enabled: punctEnabledRes.source,
        bold: punctBoldRes.source,
        color: punctColorRes.source,
        enabledDetail: punctEnabledRes.detail,
        boldDetail: punctBoldRes.detail,
        colorDetail: punctColorRes.detail,
      },
      appliedCollectionContextKey,
      collectionChainKeys,
    },
    warnings,
  };
}
