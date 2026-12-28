// The bytes of a site's file that a page and the Workers of its programs hold together. What is sent to a Worker is copied,
// but for shared memory: one copy of a file then serves the page, and every program it starts. An engine compiles, digests
// and decodes nothing that lies in shared memory, so whoever does takes a copy for as long as that lasts.

/** `bytes` in shared memory. The buffer they came in is given back, so nobody else may hold it. */
export function shareBytes (bytes: Uint8Array): Uint8Array {
  const shared = new Uint8Array(new SharedArrayBuffer(bytes.length))
  shared.set(bytes)
  giveBack(bytes)
  return shared
}

// By name: a buffer another realm made is none of this one's class.
export const isShared = (bytes: Uint8Array): boolean => Object.prototype.toString.call(bytes.buffer) === '[object SharedArrayBuffer]'

/** What `work` makes of `bytes`, which it is given outside shared memory. */
export async function withOwnBytes<T> (bytes: Uint8Array, work: (own: Uint8Array<ArrayBuffer>) => Promise<T>): Promise<T> {
  if (!isShared(bytes)) return await work(bytes as Uint8Array<ArrayBuffer>)
  const own = bytes.slice() as Uint8Array<ArrayBuffer>
  try { return await work(own) } finally { giveBack(own) }
}

/**
 * Gives a buffer back now, where its last reader is done with it: an engine does so once it collects, and a thread that waits
 * in `Atomics.wait` collects nothing. A buffer that `bytes` is a part of is left alone, as is one an engine cannot detach.
 */
export function giveBack (bytes: Uint8Array): void {
  const { buffer } = bytes
  if (isShared(bytes) || bytes.byteLength !== buffer.byteLength) return
  try { (buffer as { transfer?: (length: number) => ArrayBuffer }).transfer?.(0) } catch {}
}
