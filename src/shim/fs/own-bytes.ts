// Bytes that leave this realm. A call to the browser, or to another thread, copies the whole buffer a view lies in: a file of 1 kB
// written out of an archive of 32 MB would send all 32.

/** `data` alone in a buffer: itself where it is all of its own, else a copy. Never `slice`, which for a Buffer is a view of the same bytes. */
export const ownBytes = (data: Uint8Array): Uint8Array => data.byteLength === data.buffer.byteLength ? data : new Uint8Array(data)
