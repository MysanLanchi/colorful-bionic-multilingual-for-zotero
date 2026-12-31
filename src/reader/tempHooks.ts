export interface TemporaryHookRecord {
  target: Record<string, any>;
  prop: string;
  wrapped: (...args: any[]) => any;
  restore: () => boolean;
}

/**
 * Tracks temporary instance-scoped hooks (such as `pdfPage._intentStates.get`
 * and `intentState.renderTasks.add`) with strict ownership verification.
 *
 * Guarantees:
 * - Never mutates global prototypes (Map.prototype / Set.prototype).
 * - Never double-hooks the same target object for the same property.
 * - On restore, checks `target[prop] === wrapped` before reverting. If another
 *   plugin wrapped on top of our hook, leaves the outer chain untouched and
 *   marks our wrapper inactive (transparent passthrough), incrementing
 *   `preservedForeignHooks`.
 */
export class TemporaryHookRegistry {
  private readonly records: TemporaryHookRecord[] = [];
  private readonly hookedObjects = new Map<string, WeakSet<object>>();
  private _preservedForeignHooks = 0;
  private readonly ownerId: string;
  private readonly log?: (...args: unknown[]) => void;

  constructor(ownerId: string, log?: (...args: unknown[]) => void) {
    this.ownerId = ownerId;
    this.log = log;
  }

  get preservedForeignHooks(): number {
    return this._preservedForeignHooks;
  }

  get activeHookCount(): number {
    return this.records.length;
  }

  install(
    target: Record<string, any>,
    prop: string,
    createWrapper: (
      original: (...args: any[]) => any,
      isActive: () => boolean,
    ) => (...args: any[]) => any,
  ): boolean {
    if (!target || typeof target !== "object") {
      return false;
    }
    const existing = target[prop];
    if (typeof existing !== "function") {
      return false;
    }

    let seenSet = this.hookedObjects.get(prop);
    if (!seenSet) {
      seenSet = new WeakSet<object>();
      this.hookedObjects.set(prop, seenSet);
    }
    if (seenSet.has(target)) {
      return false;
    }
    const existingOwner = (existing as any).__cbHookOwner;
    // Already owned by our hook from a prior controller instance
    if (existingOwner === this.ownerId) {
      seenSet.add(target);
      return false;
    }
    // Owned by another variant/plugin — never wrap or clobber a foreign hook
    if (existingOwner && existingOwner !== this.ownerId) {
      this._preservedForeignHooks++;
      this.log?.(
        `Foreign temporary hook (${existingOwner}) detected on ${prop}; skipping without wrapping.`,
      );
      return false;
    }

    const wasOwn = Object.prototype.hasOwnProperty.call(target, prop);
    const original = existing;
    let active = true;

    const wrapped = createWrapper(original, () => active);
    (wrapped as any).__cbHookOwner = this.ownerId;
    (wrapped as any).__cbHookProp = prop;

    target[prop] = wrapped;
    seenSet.add(target);

    let restored = false;
    const restore = (): boolean => {
      if (restored) {
        return true;
      }
      restored = true;
      active = false;

      if (target[prop] !== wrapped) {
        // Another plugin wrapped on top of us — NEVER overwrite the outer wrapper!
        this._preservedForeignHooks++;
        this.log?.(
          `Temporary hook ${prop} was wrapped by a foreign hook; preserving outer chain in passthrough mode.`,
        );
        return false;
      }

      try {
        if (wasOwn) {
          target[prop] = original;
        } else {
          delete target[prop];
        }
        return true;
      } catch (err) {
        this.log?.(`Failed to restore temporary hook ${prop}:`, err);
        return false;
      }
    };

    this.records.push({ target, prop, wrapped, restore });
    return true;
  }

  restoreAll(): { restored: number; preservedForeign: number } {
    let restored = 0;
    const startForeign = this._preservedForeignHooks;
    // Restore in LIFO order
    while (this.records.length > 0) {
      const rec = this.records.pop()!;
      if (rec.restore()) {
        restored++;
      }
    }
    return {
      restored,
      preservedForeign: this._preservedForeignHooks - startForeign,
    };
  }
}
