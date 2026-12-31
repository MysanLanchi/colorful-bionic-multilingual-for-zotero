/**
 * Phase 3A — Session-Scoped Opening Collection Context Tracker
 *
 * Guarantees:
 * - Collection context is NEVER persisted as a permanent attribute of an item.
 * - Tracked per Reader instance via `WeakMap<object, OpeningCollectionContext>`
 *   so closing a tab/window automatically frees context.
 * - Collection identity ALWAYS includes library type + libraryID + stable collection key
 *   (NEVER collection name, display label, or array order).
 * - Unreliable or missing context cleanly resolves to `null` (Global fallback).
 */
import type { OpeningCollectionContext } from "./schema";

const CONTEXT_KEY_RE = /^lib:([a-z]+):(\d+):col:([A-Za-z0-9]{4,16})$/;

export function buildCollectionContextKey(
  libraryType: string,
  libraryID: number,
  collectionKey: string,
): string | null {
  if (
    typeof libraryType !== "string" ||
    !libraryType.trim() ||
    !Number.isInteger(libraryID) ||
    libraryID < 1 ||
    typeof collectionKey !== "string" ||
    !/^[A-Za-z0-9]{4,16}$/.test(collectionKey.trim())
  ) {
    return null;
  }
  return `lib:${libraryType.trim().toLowerCase()}:${libraryID}:col:${collectionKey.trim()}`;
}

export function parseCollectionContextKey(
  contextKey: string,
): { libraryType: string; libraryID: number; collectionKey: string } | null {
  if (typeof contextKey !== "string") {
    return null;
  }
  const m = contextKey.match(CONTEXT_KEY_RE);
  if (!m) {
    return null;
  }
  return {
    libraryType: m[1],
    libraryID: Number(m[2]),
    collectionKey: m[3],
  };
}

export function getContextConfidence(
  ctx: OpeningCollectionContext | null | undefined,
): "confirmed" | "manual" | "inferred-heuristic" | "none" {
  if (!ctx) return "none";
  if (ctx.source === "explicit-api") return "confirmed";
  if (ctx.source === "manual") return "manual";
  if (ctx.source === "pane-selection" || ctx.source === "pane-selection-inferred") {
    return "inferred-heuristic";
  }
  return "none";
}

export interface CollectionLookupNode {
  libraryType: string;
  libraryID: number;
  collectionKey: string;
  parentCollectionKey: string | null;
  displayName?: string;
}

/**
 * Build recursive collection ancestor chain ordered ROOT → ... → PARENT → OPENING.
 * Guards strictly against:
 *  - cyclic parent references (`visited` set)
 *  - cross-library parent references
 *  - invalid or deleted parent references
 */
export function buildCollectionAncestorChain(
  openingContext: OpeningCollectionContext,
  lookupParent: (
    libraryID: number,
    libraryType: string,
    collectionKey: string,
  ) => CollectionLookupNode | null,
  maxDepth = 32,
): { chain: CollectionLookupNode[]; warnings: string[] } {
  const warnings: string[] = [];
  const parsed = parseCollectionContextKey(openingContext.contextKey);
  if (!parsed) {
    return { chain: [], warnings: [`Invalid opening contextKey "${openingContext.contextKey}"`] };
  }

  const visited = new Set<string>();
  const reversed: CollectionLookupNode[] = [];

  let currentKey: string | null = parsed.collectionKey;
  let depth = 0;

  while (currentKey && depth < maxDepth) {
    const fullKey = buildCollectionContextKey(parsed.libraryType, parsed.libraryID, currentKey);
    if (!fullKey) {
      warnings.push(`Invalid collection key encountered in chain: "${currentKey}"`);
      break;
    }
    if (visited.has(fullKey)) {
      warnings.push(`Cycle detected in collection hierarchy at "${fullKey}"; stopped traversal safely.`);
      break;
    }
    visited.add(fullKey);

    const node = lookupParent(parsed.libraryID, parsed.libraryType, currentKey);
    if (!node) {
      if (depth === 0) {
        reversed.push({
          libraryType: parsed.libraryType,
          libraryID: parsed.libraryID,
          collectionKey: parsed.collectionKey,
          parentCollectionKey: openingContext.parentCollectionKey ?? null,
          displayName: openingContext.displayName,
        });
        currentKey = openingContext.parentCollectionKey ?? null;
        depth++;
        continue;
      }
      warnings.push(`Missing or deleted parent collection "${fullKey}"; stopped ancestor walk.`);
      break;
    }
    if (
      node.libraryID !== parsed.libraryID ||
      node.libraryType.toLowerCase() !== parsed.libraryType.toLowerCase()
    ) {
      warnings.push(`Cross-library parent reference blocked at "${fullKey}".`);
      break;
    }

    reversed.push(node);
    currentKey = node.parentCollectionKey;
    depth++;
  }

  if (depth >= maxDepth && currentKey) {
    warnings.push(`Collection hierarchy exceeded maxDepth=${maxDepth}; truncated safely.`);
  }

  return { chain: reversed.reverse(), warnings };
}

export class OpeningContextTracker {
  private readonly byReader = new WeakMap<object, OpeningCollectionContext>();
  private readonly byTabID = new Map<string, OpeningCollectionContext>();

  /**
   * Capture opening context for a Reader instance.
   * Only writes if a reliable context is passed (or explicitly clears to `null` when
   * opened from My Library / Search / Saved Search with no collection context).
   * Does NOT overwrite an already-established context on mere main-pane selection change.
   */
  setContext(
    readerInstance: object | null,
    tabID: string | null | undefined,
    context: OpeningCollectionContext | null,
  ): void {
    if (context === null) {
      if (readerInstance) this.byReader.delete(readerInstance);
      if (tabID) this.byTabID.delete(tabID);
      return;
    }
    const frozen: OpeningCollectionContext = Object.freeze({ ...context });
    if (readerInstance) {
      this.byReader.set(readerInstance, frozen);
    }
    if (tabID) {
      this.byTabID.set(tabID, frozen);
    }
  }

  /**
   * Read opening context strictly without modifying state or inspecting the
   * currently selected collection in the main window.
   */
  getContext(
    readerInstance: object | null,
    tabID?: string | null,
    isValidContext?: (ctx: OpeningCollectionContext) => boolean,
  ): OpeningCollectionContext | null {
    const ctx =
      (readerInstance ? this.byReader.get(readerInstance) : undefined) ??
      (tabID ? this.byTabID.get(tabID) : undefined) ??
      null;
    if (!ctx) {
      return null;
    }
    if (!parseCollectionContextKey(ctx.contextKey)) {
      return null;
    }
    if (isValidContext && !isValidContext(ctx)) {
      return null;
    }
    return ctx;
  }

  clearReader(readerInstance: object | null, tabID?: string | null): void {
    if (readerInstance) this.byReader.delete(readerInstance);
    if (tabID) this.byTabID.delete(tabID);
  }
}

/**
 * Minimal lifecycle wiring interface planned for Phase 3B/3C integration.
 * NOTE: Does NOT monkey-patch `Zotero.Reader.open`. Context captured from
 * `ZoteroPane.getSelectedCollection()` + item membership at new-tab open is
 * a best-effort heuristic — never guaranteed proof of click origin when a
 * quick search or external URI overlaps a selected collection.
 */
export interface OpeningContextLifecycleHooks {
  /** Called once when a brand-new Reader instance is first observed (e.g. `renderToolbar`). */
  captureOnNewReader: (
    readerInstance: object,
    tabID: string | null,
    attachmentItemID: number,
  ) => OpeningCollectionContext | null;
  /** Verify that an existing stored context still points to a live collection in its library. */
  isCollectionLive: (ctx: OpeningCollectionContext) => boolean;
  /** Called when a Reader tab or standalone window closes to drop session context. */
  onReaderClosed: (readerInstance: object, tabID: string | null) => void;
}
