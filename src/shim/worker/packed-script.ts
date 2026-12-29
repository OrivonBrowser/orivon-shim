// A Worker's script that a bundle carries packed (raw deflate, base64), unpacked once for the realm into a blob: URL.

import { inflateRaw } from 'pako'

/** `packed` is a function, so that a bundle that starts no child leaves the scripts out: read here, they would stay in all of them. */
export interface Script { readonly packed: () => string[], url?: string, loading?: Promise<void> | undefined }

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
export function urlOf (script: Script): string {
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

/** Settles once the script is unpacked, off this thread; `undefined` where it is, or where the platform cannot. */
export function loaded (script: Script): Promise<void> | undefined {
  if (script.url !== undefined || typeof DecompressionStream !== 'function') return undefined
  return (script.loading ??= load(script).catch(() => {}))
}
