// `buffer.resolveObjectURL`: the `Blob` behind a URL the page's `URL.createObjectURL` made.
//
// Node keeps a table of its own `blob:nodedata:<id>` URLs and answers from it at once. A page has no table to read:
// `URL.createObjectURL` hands out `blob:<origin>/<id>` and nothing turns one back into the Blob, and `fetch` answers
// later. A synchronous `XMLHttpRequest` for the URL is the one platform call that answers within the call, so this
// reads the bytes and the type that way and returns a new Blob of them, as Node returns a new Blob on each call. The
// page's own thread reads a synchronous response as text (a binary response type is refused there), through the
// `x-user-defined` decoding that keeps every byte; a Worker asks for an `ArrayBuffer`.
//
// Differences from Node, all of which answer `undefined`, as Node does for a URL it does not know: a `blob:nodedata:`
// URL (the page never makes one), a URL made by another origin, a revoked URL, a page whose Content-Security-Policy
// does not let `connect-src` reach `blob:`, and a context with no `XMLHttpRequest` (a service worker).

/** The bytes and the type behind a `blob:` URL, or undefined when the platform cannot read it. */
function readBlobUrl (url: string): { bytes: Uint8Array, type: string } | undefined {
  const Request = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest
  if (Request === undefined) return undefined
  try {
    const request = new Request()
    request.open('GET', url, false)
    // A Window refuses a binary response type to a synchronous request; a Worker takes it.
    let binary = true
    try {
      request.responseType = 'arraybuffer'
    } catch {
      binary = false
      request.overrideMimeType('text/plain; charset=x-user-defined')
    }
    request.send()
    if (request.status !== 200) return undefined
    const type = request.getResponseHeader('Content-Type') ?? ''
    if (binary) return { bytes: new Uint8Array(request.response as ArrayBuffer), type }
    // x-user-defined puts a byte above 0x7f in U+F780 to U+F7FF: the low byte is the byte.
    const text = request.responseText
    const bytes = new Uint8Array(text.length)
    for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index) & 0xff
    return { bytes, type }
  } catch {
    return undefined
  }
}

/** Node's `buffer.resolveObjectURL(id)`: a Blob of the data the URL names, or `undefined`. */
export function resolveObjectURL (url: unknown): Blob | undefined {
  // The same coercion Node makes before anything else, so a Symbol or an object whose `toString` throws does too.
  const text = `${url as string}`
  let target: string
  try {
    const parsed = new URL(text)
    if (parsed.protocol !== 'blob:') return undefined
    // Node's table answers by the id alone: a query or a fragment on the URL changes nothing.
    target = `blob:${parsed.pathname}`
  } catch {
    return undefined
  }
  const read = readBlobUrl(target)
  return read === undefined ? undefined : new Blob([read.bytes as BlobPart], { type: read.type })
}
