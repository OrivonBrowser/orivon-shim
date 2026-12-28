// Starts a child Worker from a prebuilt runtime: runtime.ts, bundled into runtime.generated.json, or for a WASIX
// program the much smaller runtime-wasix.ts, bundled into runtime-wasix.generated.json, with the window part before it
// (runtime-wasix-window.generated.json) where the start needs that (window-part.ts). A blob: URL needs no bundler support for workers
// and passes the served CSP's `worker-src 'self' blob:`. Each script is held packed (raw deflate, base64) and unpacked
// once for the realm, at the first start of a child, into the blob itself: no copy of its text stays in memory.

import { inflateRaw } from 'pako'
import runtime from './runtime.generated.json'
import wasixRuntime from './runtime-wasix.generated.json'
import windowPart from './runtime-wasix-window.generated.json'
// The licence notices of the code inside the packed scripts, which a reader of a bundle must still find.
import './runtime-notices.generated.js'

/** `packed` is a function, so that a bundle that starts no child leaves the scripts out: read here, they would stay in all of them. */
interface Script { readonly packed: () => string[], url?: string, loading?: Promise<void> | undefined }

const full: Script = { packed: () => [runtime.packed] }
const wasixOnly: Script = { packed: () => [wasixRuntime.packed] }
const windowed: Script = { packed: () => [windowPart.packed, wasixRuntime.packed] }

const scriptOf = (wasix: boolean, window: boolean): Script => wasix ? (window ? windowed : wasixOnly) : full

const TYPE = 'text/javascript'

function bytesOf (packed: string): Uint8Array<ArrayBuffer> {
  const decode = (Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> }).fromBase64
  if (decode !== undefined) return decode.call(Uint8Array, packed)
  const text = atob(packed)
  const bytes = new Uint8Array(text.length)
  for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at)
  return bytes
}

const inflated = (packed: string): Uint8Array<ArrayBuffer> => inflateRaw(bytesOf(packed)) as Uint8Array<ArrayBuffer>

/** The script's address, unpacked here and now where no start before this one has done it. */
function urlOf (script: Script): string {
  return (script.url ??= URL.createObjectURL(new Blob(script.packed().map(inflated), { type: TYPE })))
}

/** Unpacks off the thread, for a start that can wait. */
async function load (script: Script): Promise<void> {
  const parts = await Promise.all(script.packed().map(async (text) => {
    const bytes = bytesOf(text)
    // One chunk handed over as it is: a Blob's stream would first copy the bytes out to the browser's blob store.
    const packed = new ReadableStream<Uint8Array<ArrayBuffer>>({ start (controller) { controller.enqueue(bytes); controller.close() } })
    const unpacked = packed.pipeThrough(new DecompressionStream('deflate-raw'))
    return await new Response(unpacked, { headers: { 'content-type': TYPE } }).blob()
  }))
  // A start that could not wait may have unpacked it meanwhile.
  script.url ??= URL.createObjectURL(parts.length === 1 ? parts[0] as Blob : new Blob(parts, { type: TYPE }))
}

/**
 * Settles once a child can start with no unpacking on this thread; `undefined` where it can now. Where the platform's
 * own unpacking fails, the start that follows unpacks here instead.
 */
export function loadChildRuntime (wasix = false, window = false): Promise<void> | undefined {
  const script = scriptOf(wasix, window)
  if (script.url !== undefined || typeof DecompressionStream !== 'function') return undefined
  return (script.loading ??= load(script).catch(() => {}))
}

/** The runtime's address, for a realm that starts a child Worker of this one's (thread-maker.ts). */
export function childWorkerUrl (): string {
  return urlOf(full)
}

/** `wasix`: the Worker takes nothing but a WASIX program's spawn. `window`: it needs the window part. */
export function createChildWorker (name: string, wasix = false, window = false): Worker {
  return new Worker(urlOf(scriptOf(wasix, window)), { type: 'module', name })
}

/** What says why a Worker did not load, where the browser does not: nothing here, the script is in the bundle. */
export function childRuntimeMissing (): string | undefined {
  return undefined
}
