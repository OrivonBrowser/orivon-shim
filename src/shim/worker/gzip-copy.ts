// Files of a site served as gzip copies, for whoever reads them: the page, a kernel, and the part a kernel is given for windows.

/**
 * What a gzip copy holds. A server that says the copy is an encoding has had the browser unpack it already, and one that packs
 * what it sends says nothing of the copy inside, so the bytes tell and not the headers.
 */
export async function ungzipped (bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes
  if (typeof DecompressionStream === 'undefined') throw Object.assign(new Error('this browser unpacks no gzip copy'), { code: 'unavailable' })
  const packed = new ReadableStream<Uint8Array<ArrayBuffer>>({ start (to) { to.enqueue(bytes as Uint8Array<ArrayBuffer>); to.close() } })
  return new Uint8Array(await new Response(packed.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
}
