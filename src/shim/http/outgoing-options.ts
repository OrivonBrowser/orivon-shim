// The two keys Node's OutgoingMessage holds its options under, and the reader of the `uniqueHeaders` option. They are
// defined here, beneath outgoing-message.ts and server.ts, so the message, the server and the `_http_outgoing` module name
// the same symbols.

/** Where an OutgoingMessage keeps its `highWaterMark` option. */
export const kHighWaterMark: unique symbol = Symbol('kHighWaterMark')

/** Where an OutgoingMessage (and the server that made it) keeps the set of header names sent once, their values joined by `; `. */
export const kUniqueHeaders: unique symbol = Symbol('kUniqueHeaders')

/** The `uniqueHeaders` option as the lower-cased names it lists, or null when it is not an array. */
export function parseUniqueHeadersOption (headers: unknown): Set<string> | null {
  if (!Array.isArray(headers)) return null
  const unique = new Set<string>()
  const length = headers.length
  for (let i = 0; i < length; i++) {
    unique.add((headers[i] as string).toLowerCase())
  }
  return unique
}
