/**
 * Centralized adapter encapsulating PDF.js internal interfaces for Phase 2C.1 B1 integration.
 *
 * Isolates all knowledge of `CanvasGraphics.prototype.executeOperatorList`,
 * `operatorList.{fnArray, argsArray, lastChunk}`, and `OPS` numeric opcodes in one file,
 * with strict patch-ownership verification, foreign-wrapper preservation, and fail-safe
 * degradation to Option A on any incompatibility or runtime exception.
 */

export interface PdfJsOperatorListLike {
  fnArray: number[];
  argsArray: unknown[][];
  lastChunk?: boolean;
}

export interface PdfJsOpsMap {
  beginText: number;
  endText: number;
  setCharSpacing: number;
  setLeading: number;
  setFont: number;
  moveText: number;
  setLeadingMoveText: number;
  setTextMatrix: number;
  nextLine: number;
  showText: number;
}

export const DEFAULT_PDFJS_OPS: PdfJsOpsMap = {
  beginText: 31,
  endText: 32,
  setCharSpacing: 33,
  setLeading: 36,
  setFont: 37,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
};

export interface ExecuteOpListPatchHandle {
  installed: boolean;
  reason: "patched" | "already-owned" | "foreign-patch-detected" | "missing-method";
  uninstall: () => boolean;
}

interface PatchedExecuteOpListFn {
  (...args: unknown[]): unknown;
  __cbPatchOwner?: string;
  __cbOriginal?: (...args: unknown[]) => unknown;
}

/**
 * Safely resolve PDF.js OPS numeric opcodes from `pdfjsLib.OPS` with defaults.
 */
export function resolvePdfJsOps(rawOps?: Record<string, unknown>): PdfJsOpsMap {
  const num = (key: keyof PdfJsOpsMap): number => {
    const v = rawOps?.[key];
    return typeof v === "number" ? v : DEFAULT_PDFJS_OPS[key];
  };
  return {
    beginText: num("beginText"),
    endText: num("endText"),
    setCharSpacing: num("setCharSpacing"),
    setLeading: num("setLeading"),
    setFont: num("setFont"),
    moveText: num("moveText"),
    setLeadingMoveText: num("setLeadingMoveText"),
    setTextMatrix: num("setTextMatrix"),
    nextLine: num("nextLine"),
    showText: num("showText"),
  };
}

/**
 * Validate minimal PDF.js `operatorList` shape without mutating it.
 */
export function isValidOperatorList(val: unknown): val is PdfJsOperatorListLike {
  if (!val || typeof val !== "object") {
    return false;
  }
  const obj = val as Record<string, unknown>;
  return Array.isArray(obj.fnArray) && Array.isArray(obj.argsArray);
}

function isLikelyNativeExecuteOperatorList(
  fn: unknown,
  ownerId: string,
): boolean {
  if (typeof fn !== "function") {
    return false;
  }
  const tagged = fn as PatchedExecuteOpListFn;
  if (tagged.__cbPatchOwner === ownerId) {
    return true;
  }
  if (tagged.__cbPatchOwner && tagged.__cbPatchOwner !== ownerId) {
    return false;
  }
  try {
    const src = Function.prototype.toString.call(fn);
    return (
      /^executeOperatorList\s*\(/.test(src) ||
      /^function\s+executeOperatorList\s*\(/.test(src)
    );
  } catch {
    return false;
  }
}

/**
 * Install an ownership-guarded wrapper on `CanvasGraphics.prototype.executeOperatorList`.
 * Never mutates `operatorList`; any error inside `onBeforeExecute` is caught and routed
 * to `onError` so PDF.js rendering continues uninterrupted (degrading cleanly to Option A).
 */
export function installExecuteOperatorListPatch(
  canvasGraphicsPrototype: Record<string | number, unknown>,
  options: {
    ownerId: string;
    isEnabled: () => boolean;
    onBeforeExecute: (gfx: object, operatorList: PdfJsOperatorListLike) => void;
    onError: (err: unknown) => void;
    log?: (...args: unknown[]) => void;
  },
): ExecuteOpListPatchHandle {
  const { ownerId, isEnabled, onBeforeExecute, onError, log } = options;
  const existing = canvasGraphicsPrototype.executeOperatorList;

  if (typeof existing !== "function") {
    return {
      installed: false,
      reason: "missing-method",
      uninstall: () => false,
    };
  }

  const existingTagged = existing as PatchedExecuteOpListFn;
  if (existingTagged.__cbPatchOwner === ownerId) {
    return {
      installed: true,
      reason: "already-owned",
      uninstall: () => false,
    };
  }

  if (!isLikelyNativeExecuteOperatorList(existing, ownerId)) {
    log?.(
      "Foreign executeOperatorList wrapper detected; B1 pre-scanner disabled safely (degrading to Option A).",
    );
    return {
      installed: false,
      reason: "foreign-patch-detected",
      uninstall: () => false,
    };
  }

  const original = existing as (...args: unknown[]) => unknown;
  let active = true;

  const wrapped: PatchedExecuteOpListFn = function (
    this: object,
    ...args: unknown[]
  ) {
    if (active && isEnabled() && this && isValidOperatorList(args[0])) {
      try {
        onBeforeExecute(this, args[0]);
      } catch (err) {
        onError(err);
      }
    }
    return original.apply(this, args);
  };

  wrapped.__cbPatchOwner = ownerId;
  wrapped.__cbOriginal = original;
  canvasGraphicsPrototype.executeOperatorList = wrapped;

  return {
    installed: true,
    reason: "patched",
    uninstall: () => {
      active = false;
      if (canvasGraphicsPrototype.executeOperatorList === wrapped) {
        canvasGraphicsPrototype.executeOperatorList = original;
        return true;
      }
      // Another wrapper was installed outside ours; leave chain intact as transparent passthrough.
      return false;
    },
  };
}
