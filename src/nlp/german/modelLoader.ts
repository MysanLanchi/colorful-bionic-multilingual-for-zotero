/**
 * Phase 4B — On-Demand German Model Loader & Shared Singleton Resource Manager
 *
 * Strictly pure TypeScript (ZERO Node.js `fs`/`crypto`/`zlib` dependencies).
 * Designed for Zotero 10 (Gecko 140) sandbox AND Node.js 18+ test environments:
 *   - Uses Web `fetch()` (supports `jar:file://...xpi!/`, `chrome://`, `file://`)
 *   - Optional Zotero `IOUtils.read` / `IOUtils.readUTF8` transport (for L1 external local packs)
 *   - Optional gzip decompression via standard Web Streams `DecompressionStream("gzip")`
 *   - Optional SHA-256 verification via Web Crypto `crypto.subtle.digest("SHA-256", ...)`
 *
 * Lifecycle guarantees (§6):
 *   - English-only reading NEVER loads the German model (`isLoaded() === false`, 0 ms cost).
 *   - First German request initializes the model once; concurrent requests coalesce on one Promise.
 *   - Multiple Readers share the single loaded `GermanPerceptronTagger` instance.
 *   - Corrupt/missing/hash-mismatched payloads fail safely without crashing callers.
 *   - `dispose()` releases model weight references cleanly on plugin shutdown.
 */
import {
  GermanPerceptronTagger,
  validateGermanPerceptronModel,
  type GermanPerceptronModelData,
} from "./perceptronTagger";

export const DEFAULT_CUSTOM_GERMAN_MODEL_VERSION = "custom-german-perceptron-v1";

export interface GermanModelLoadMetrics {
  transport: string;
  compressed: boolean;
  compressedBytes: number | null;
  rawBytes: number | null;
  transportReadMs: number;
  decompressMs: number;
  sha256VerifyMs: number;
  jsonParseMs: number;
  constructMs: number;
  totalInitMs: number;
  sha256Verified: boolean;
  actualSha256?: string;
}

export interface GermanModelPayload {
  /** Pre-parsed model object (unit tests / static injection). */
  modelObject?: GermanPerceptronModelData;
  /** Raw UTF-8 JSON bytes or gzip-compressed bytes. */
  bytes?: Uint8Array;
  /** Raw UTF-8 JSON string. */
  jsonText?: string;
  /** True when `bytes` is gzip-compressed. */
  compressed?: boolean;
  /** Descriptive transport label for diagnostics. */
  transportName?: string;
}

export type GermanModelTransport = () => Promise<GermanModelPayload> | GermanModelPayload;

export interface GermanModelManagerOptions {
  transport: GermanModelTransport;
  modelVersion?: string;
  /** Expected lowercase hex SHA-256 of the UNCOMPRESSED JSON bytes. */
  expectedSha256?: string;
  /**
   * Explicitly allow pre-parsed `modelObject` payloads in unit tests when NO `expectedSha256`
   * is configured. Defaults to `false` (fail-closed) so production loading paths must supply
   * serialized bytes (or text) and cannot bypass SHA-256 verification.
   */
  allowUnverifiedModelObject?: boolean;
}

export interface GermanModelLease {
  readonly token: symbol;
  readonly generation: number;
  readonly tagger: GermanPerceptronTagger;
  /** Idempotent release for this exact lease token. Safe no-op if already released or stale. */
  release(options?: { autoDisposeWhenZero?: boolean }): void;
}

export interface GermanModelManagerStatus {
  modelVersion: string;
  loaded: boolean;
  loading: boolean;
  failed: boolean;
  loadAttempts: number;
  activeLeaseCount: number;
  lastError?: string;
  lastMetrics?: GermanModelLoadMetrics;
}

interface SubtleCryptoLike {
  digest(algorithm: string, data: BufferSource): Promise<ArrayBuffer>;
}

interface DecompressionStreamCtorLike {
  new (format: "gzip"): {
    writable: WritableStream<Uint8Array>;
    readable: ReadableStream<Uint8Array>;
  };
}

interface IOUtilsLike {
  read(path: string): Promise<Uint8Array>;
  readUTF8(path: string): Promise<string>;
}

function nowMs(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === "function" ? perf.now() : Date.now();
}

function bytesToHex(buf: ArrayBuffer): string {
  const arr = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function getMainWindowSafe(): any {
  try {
    const zot =
      (globalThis as { Zotero?: any }).Zotero ??
      (typeof _globalThis !== "undefined"
        ? (_globalThis as unknown as { Zotero?: any }).Zotero
        : undefined);
    return zot?.getMainWindow?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * Compute lowercase SHA-256 hex digest using standard Web Crypto (`crypto.subtle`),
 * available natively in Gecko 140 (Zotero 10) and Node.js 18+.
 */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
  const g = globalThis as { crypto?: { subtle?: SubtleCryptoLike } };
  let subtle = g.crypto?.subtle;
  if (!subtle) {
    subtle = getMainWindowSafe()?.crypto?.subtle;
  }
  if (!subtle || typeof subtle.digest !== "function") {
    return null;
  }
  const slice =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : (bytes.slice().buffer as ArrayBuffer);
  const digest = await subtle.digest("SHA-256", slice);
  return bytesToHex(digest);
}

function resolveDecompressionStreamCtor(): DecompressionStreamCtorLike | null {
  const g = globalThis as { DecompressionStream?: DecompressionStreamCtorLike };
  if (typeof g.DecompressionStream === "function") {
    return g.DecompressionStream;
  }
  const win = getMainWindowSafe();
  if (win && typeof win.DecompressionStream === "function") {
    return win.DecompressionStream;
  }
  return null;
}

/**
 * Decompress gzipped bytes using standard Web Streams `DecompressionStream("gzip")`,
 * available natively on `globalThis` in Node.js 18+ / browser windows and on
 * `Zotero.getMainWindow().DecompressionStream` in Zotero 10 (Gecko 140) bootstrap sandboxes.
 */
export async function decompressGzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
  const DS = resolveDecompressionStreamCtor();
  if (typeof DS !== "function") {
    throw new Error("DecompressionStream('gzip') is unavailable in this runtime");
  }
  // When DS comes from another Gecko window compartment, clone/wrap via Response if available
  // to avoid cross-compartment Xray issues on WritableStream.write(Uint8Array).
  const mainWin = getMainWindowSafe();

  let readable: ReadableStream<Uint8Array>;
  let writePromise: Promise<void> = Promise.resolve();

  if (mainWin && typeof mainWin.Response === "function" && !(typeof (globalThis as { DecompressionStream?: unknown }).DecompressionStream === "function")) {
    const ab =
      compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength
        ? (compressed.buffer as ArrayBuffer)
        : (compressed.slice().buffer as ArrayBuffer);
    const resp = new mainWin.Response(ab);
    if (!resp.body) {
      throw new Error("Window Response.body is null during gzip decompression");
    }
    const ds = new DS("gzip");
    readable = resp.body.pipeThrough(ds as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  } else {
    const ds = new DS("gzip");
    const writer = ds.writable.getWriter();
    writePromise = writer.write(compressed).then(() => writer.close());
    readable = ds.readable;
  }

  const reader = readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      const copy = value instanceof Uint8Array ? value : new Uint8Array(value);
      chunks.push(copy);
      totalLen += copy.byteLength;
    }
  }
  await writePromise;

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Transport for Zotero XPI `jar:rootURI` / `chrome://` / HTTP-free local URIs via `fetch()`.
 */
export function createFetchModelTransport(
  uri: string,
  options: { compressed?: boolean } = {},
): GermanModelTransport {
  const compressed = options.compressed ?? uri.toLowerCase().endsWith(".gz");
  return async () => {
    const g = globalThis as {
      fetch?: (u: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;
    };
    const mainWin = getMainWindowSafe();
    const fetchFn =
      typeof g.fetch === "function"
        ? g.fetch
        : typeof mainWin?.fetch === "function"
          ? mainWin.fetch.bind(mainWin)
          : undefined;
    if (typeof fetchFn !== "function") {
      throw new Error("fetch() is unavailable in this runtime");
    }
    const resp = await fetchFn(uri);
    if (!resp.ok) {
      throw new Error(`Model fetch failed (HTTP ${resp.status}) for ${uri}`);
    }
    if (compressed) {
      const ab = await resp.arrayBuffer();
      return {
        bytes: new Uint8Array(ab),
        compressed: true,
        transportName: "fetch-gzip",
      };
    }
    const ab = await resp.arrayBuffer();
    return {
      bytes: new Uint8Array(ab),
      compressed: false,
      transportName: "fetch-json",
    };
  };
}

/**
 * Transport for Zotero 10 local filesystem reads via `IOUtils` (for future L1 external language pack).
 */
export function createIOUtilsModelTransport(
  filePath: string,
  options: { compressed?: boolean; ioUtils?: IOUtilsLike } = {},
): GermanModelTransport {
  const compressed = options.compressed ?? filePath.toLowerCase().endsWith(".gz");
  return async () => {
    const io = options.ioUtils ?? (globalThis as { IOUtils?: IOUtilsLike }).IOUtils;
    if (!io || typeof io.read !== "function") {
      throw new Error("Zotero IOUtils.read() is unavailable in this runtime");
    }
    const bytes = await io.read(filePath);
    return {
      bytes,
      compressed,
      transportName: compressed ? "ioutils-gzip" : "ioutils-json",
    };
  };
}

/**
 * Transport for tests or pre-injected in-memory model data.
 */
export function createStaticModelTransport(
  provider: GermanModelPayload | (() => GermanModelPayload | Promise<GermanModelPayload>),
): GermanModelTransport {
  return async () => {
    const payload = typeof provider === "function" ? await provider() : provider;
    return {
      transportName: payload.transportName ?? "static-memory",
      ...payload,
    };
  };
}

/**
 * Shared lazy singleton manager for `GermanPerceptronTagger`.
 * Multiple Readers/adapters acquire leases to the same in-memory tagger instance
 * and release them cleanly on close/shutdown.
 */
export class GermanModelManager {
  readonly modelVersion: string;
  private readonly transport: GermanModelTransport;
  private readonly expectedSha256?: string;
  private readonly allowUnverifiedModelObject: boolean;

  private generation = 0;
  private instance: GermanPerceptronTagger | null = null;
  private instanceGeneration = -1;
  private inflight: Promise<GermanPerceptronTagger> | null = null;
  private inflightGeneration = -1;
  private failed = false;
  private failedGeneration = -1;
  private lastError?: string;
  private lastMetrics?: GermanModelLoadMetrics;
  private loadAttempts = 0;
  private readonly activeLeaseTokens = new Map<symbol, number>();

  constructor(options: GermanModelManagerOptions) {
    this.transport = options.transport;
    this.modelVersion = options.modelVersion ?? DEFAULT_CUSTOM_GERMAN_MODEL_VERSION;
    if (options.expectedSha256 !== undefined) {
      const normalized = options.expectedSha256.toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(normalized)) {
        throw new Error(
          `Invalid expectedSha256 format: must be 64 lowercase hex characters`,
        );
      }
      this.expectedSha256 = normalized;
    }
    this.allowUnverifiedModelObject = Boolean(options.allowUnverifiedModelObject);
  }

  isLoaded(): boolean {
    return this.instance !== null && this.instanceGeneration === this.generation;
  }

  getLoadedInstance(): GermanPerceptronTagger | null {
    return this.isLoaded() ? this.instance : null;
  }

  hasLease(token: symbol): boolean {
    const storedGen = this.activeLeaseTokens.get(token);
    return storedGen !== undefined && storedGen === this.generation;
  }

  /**
   * Lazily load (or reuse) the shared `GermanPerceptronTagger` instance.
   * Concurrent calls in the same generation coalesce onto the single in-flight Promise.
   *
   * Disposal/generation safety:
   *   - If `dispose()` runs while a load is in flight, the stale load rejects with a
   *     cancellation error, NEVER resurrects `this.instance`, NEVER updates `this.lastMetrics`,
   *     and NEVER overwrites a newer generation's `instance`, `failed`, or `inflight` state.
   */
  load(): Promise<GermanPerceptronTagger> {
    if (this.instance !== null && this.instanceGeneration === this.generation) {
      return Promise.resolve(this.instance);
    }
    if (this.inflight !== null && this.inflightGeneration === this.generation) {
      return this.inflight;
    }
    if (this.failed && this.failedGeneration === this.generation) {
      return Promise.reject(new Error(this.lastError || "German model manager previously failed"));
    }

    const myGen = this.generation;
    this.failed = false;
    this.failedGeneration = -1;
    this.lastError = undefined;
    this.loadAttempts++;

    let currentPromise!: Promise<GermanPerceptronTagger>;
    currentPromise = this._performLoad(myGen)
      .then(({ tagger, metrics }) => {
        if (myGen !== this.generation) {
          throw new Error("German model load cancelled by dispose()");
        }
        this.instance = tagger;
        this.instanceGeneration = myGen;
        this.lastMetrics = metrics;
        this.failed = false;
        this.failedGeneration = -1;
        this.lastError = undefined;
        return tagger;
      })
      .catch((err) => {
        if (myGen === this.generation) {
          this.failed = true;
          this.failedGeneration = myGen;
          this.lastError = String((err as Error)?.message ?? err);
        }
        throw err;
      })
      .finally(() => {
        if (this.inflight === currentPromise) {
          this.inflight = null;
          this.inflightGeneration = -1;
        }
      });

    this.inflight = currentPromise;
    this.inflightGeneration = myGen;
    return currentPromise;
  }

  /**
   * Acquire a token-scoped lease for an adapter/Reader; loads lazily if needed.
   * Throws a cancellation error if `dispose()` ran while loading, without recording a lease.
   */
  async acquireLease(): Promise<GermanModelLease> {
    const targetGen = this.generation;
    const tagger = await this.load();
    if (
      targetGen !== this.generation ||
      this.instance !== tagger ||
      this.instanceGeneration !== this.generation
    ) {
      throw new Error("German model load cancelled by dispose()");
    }
    const token = Symbol("german-model-lease");
    const leaseGen = this.generation;
    this.activeLeaseTokens.set(token, leaseGen);
    let released = false;
    return {
      token,
      generation: leaseGen,
      tagger,
      release: (options?: { autoDisposeWhenZero?: boolean }) => {
        if (released) return;
        released = true;
        this._releaseToken(token, leaseGen, options);
      },
    };
  }

  /** Legacy convenience wrapper; prefer `acquireLease()` for exact per-owner release safety. */
  async acquire(): Promise<GermanPerceptronTagger> {
    const lease = await this.acquireLease();
    return lease.tagger;
  }

  /**
   * Release an adapter/Reader lease.
   * Prefer passing the lease token or calling `lease.release()`. Calling with a stale token
   * from an earlier disposed generation is a safe no-op and never affects active leases.
   */
  release(
    tokenOrOptions?: symbol | { autoDisposeWhenZero?: boolean },
    maybeOptions: { autoDisposeWhenZero?: boolean } = {},
  ): void {
    if (typeof tokenOrOptions === "symbol") {
      this._releaseToken(tokenOrOptions, undefined, maybeOptions);
      return;
    }
    const opts = tokenOrOptions ?? {};
    const first = this.activeLeaseTokens.keys().next();
    if (!first.done) {
      this._releaseToken(first.value, undefined, opts);
    }
  }

  private _releaseToken(
    token: symbol,
    expectedGen: number | undefined,
    options: { autoDisposeWhenZero?: boolean } = {},
  ): void {
    const storedGen = this.activeLeaseTokens.get(token);
    if (storedGen === undefined) return;
    if (expectedGen !== undefined && storedGen !== expectedGen) return;
    this.activeLeaseTokens.delete(token);
    if (
      options.autoDisposeWhenZero &&
      storedGen === this.generation &&
      this.activeLeaseTokens.size === 0
    ) {
      this.dispose();
    }
  }

  /** Clear failure latch for the current generation to permit an explicit retry. */
  resetFailure(): void {
    this.failed = false;
    this.failedGeneration = -1;
    this.lastError = undefined;
  }

  /**
   * Release loaded model weights, invalidate all existing leases, and advance the generation
   * counter so any still-running prior load cannot resurrect weights or clobber future loads.
   * Calling `load()` / `acquireLease()` after `dispose()` starts a clean new generation
   * (supporting plugin disable -> re-enable).
   */
  dispose(): void {
    this.generation++;
    this.instance = null;
    this.instanceGeneration = -1;
    this.inflight = null;
    this.inflightGeneration = -1;
    this.failed = false;
    this.failedGeneration = -1;
    this.lastError = undefined;
    this.lastMetrics = undefined;
    this.activeLeaseTokens.clear();
  }

  getStatus(): GermanModelManagerStatus {
    return {
      modelVersion: this.modelVersion,
      loaded: this.isLoaded(),
      loading: this.inflight !== null && this.inflightGeneration === this.generation,
      failed: this.failed && this.failedGeneration === this.generation,
      loadAttempts: this.loadAttempts,
      activeLeaseCount: this.activeLeaseTokens.size,
      lastError: this.lastError,
      lastMetrics: this.lastMetrics ? { ...this.lastMetrics } : undefined,
    };
  }

  private _assertCurrentGeneration(expectedGen: number): void {
    if (expectedGen !== this.generation) {
      throw new Error("German model load cancelled by dispose()");
    }
  }

  private async _performLoad(
    expectedGen: number,
  ): Promise<{ tagger: GermanPerceptronTagger; metrics: GermanModelLoadMetrics }> {
    const tTotal0 = nowMs();
    const tRead0 = nowMs();
    const payload = await this.transport();
    const transportReadMs = nowMs() - tRead0;
    this._assertCurrentGeneration(expectedGen);

    const hasObj = payload.modelObject !== undefined;
    const hasBytes = payload.bytes !== undefined;
    const hasText = payload.jsonText !== undefined;
    const sourceCount = Number(hasObj) + Number(hasBytes) + Number(hasText);
    if (sourceCount === 0) {
      throw new Error("German model transport returned empty payload");
    }
    if (sourceCount > 1) {
      throw new Error(
        "German model transport returned ambiguous mixed payload; supply exactly one of bytes, jsonText, or modelObject",
      );
    }

    let decompressMs = 0;
    let sha256VerifyMs = 0;
    let jsonParseMs = 0;
    let compressedBytes: number | null = null;
    let rawBytes: number | null = null;
    let sha256Verified = false;
    let actualSha256: string | undefined;
    let modelObj: unknown;

    if (hasObj) {
      const transportName = (payload.transportName ?? "").toLowerCase();
      const isProdTransport =
        transportName.startsWith("fetch") || transportName.startsWith("ioutils");
      if (this.expectedSha256 || isProdTransport || !this.allowUnverifiedModelObject) {
        throw new Error(
          "Pre-parsed modelObject payload is disallowed when integrity verification is required",
        );
      }
      modelObj = payload.modelObject;
    } else {
      let verifiedBytes: Uint8Array;

      if (hasBytes) {
        if (payload.compressed) {
          compressedBytes = payload.bytes!.byteLength;
          const compressedSnapshot = payload.bytes!.slice();
          const tDec0 = nowMs();
          verifiedBytes = await decompressGzipBytes(compressedSnapshot);
          decompressMs = nowMs() - tDec0;
          this._assertCurrentGeneration(expectedGen);
        } else {
          // Snapshot bytes before hashing to prevent TOCTOU mutation between digest and JSON.parse.
          verifiedBytes = payload.bytes!.slice();
        }
      } else {
        if (typeof payload.jsonText !== "string") {
          throw new Error("German model payload jsonText must be a string");
        }
        verifiedBytes = new TextEncoder().encode(payload.jsonText);
      }
      rawBytes = verifiedBytes.byteLength;

      if (this.expectedSha256) {
        const tSha0 = nowMs();
        const digest = await computeSha256Hex(verifiedBytes);
        sha256VerifyMs = nowMs() - tSha0;
        this._assertCurrentGeneration(expectedGen);
        if (!digest) {
          throw new Error("SHA-256 verification requested but crypto.subtle is unavailable");
        }
        actualSha256 = digest;
        if (digest !== this.expectedSha256) {
          throw new Error(
            `German model SHA-256 mismatch: expected ${this.expectedSha256}, got ${digest}`,
          );
        }
        sha256Verified = true;
      }

      const tParse0 = nowMs();
      // ALWAYS decode and parse the exact `verifiedBytes` buffer that was SHA-256 hashed.
      const jsonStr = new TextDecoder("utf-8", { fatal: true }).decode(verifiedBytes);
      modelObj = JSON.parse(jsonStr);
      jsonParseMs = nowMs() - tParse0;
    }

    const tConstruct0 = nowMs();
    validateGermanPerceptronModel(modelObj);
    const tagger = new GermanPerceptronTagger(modelObj);
    const constructMs = nowMs() - tConstruct0;
    const totalInitMs = nowMs() - tTotal0;
    this._assertCurrentGeneration(expectedGen);

    return {
      tagger,
      metrics: {
        transport: payload.transportName ?? "custom",
        compressed: Boolean(payload.compressed),
        compressedBytes,
        rawBytes,
        transportReadMs: Number(transportReadMs.toFixed(2)),
        decompressMs: Number(decompressMs.toFixed(2)),
        sha256VerifyMs: Number(sha256VerifyMs.toFixed(2)),
        jsonParseMs: Number(jsonParseMs.toFixed(2)),
        constructMs: Number(constructMs.toFixed(2)),
        totalInitMs: Number(totalInitMs.toFixed(2)),
        sha256Verified,
        actualSha256,
      },
    };
  }
}
