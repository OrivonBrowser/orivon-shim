// What http.WebSocket does before and around the frames: the arguments of its constructor and of close(), the
// opening handshake's key and answer, and the payload of a close frame. Each follows what Node's WebSocket accepts and
// throws; the DOMException names and their messages are the ones it uses.

import { HTTP_TOKEN } from './header-tokens.js'
import { ProtocolError } from './websocket-frames.js'

const HANDSHAKE_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/** What a close frame may carry beyond its two code bytes (RFC 6455 section 5.5.1). */
const MAX_REASON_BYTES = 123

/** The code a close event reports when the peer sent none. */
export const NO_STATUS_RECEIVED = 1005
/** The code of a connection that closed without a closing handshake. */
export const ABNORMAL_CLOSURE = 1006

const encoder = new TextEncoder()

/** A `Sec-WebSocket-Key`: sixteen random bytes, base64. */
export function newHandshakeKey (): string {
  return btoa(String.fromCharCode(...globalThis.crypto.getRandomValues(new Uint8Array(16))))
}

/** The `Sec-WebSocket-Accept` a server answers `key` with. */
export async function acceptFor (key: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-1', encoder.encode(key + HANDSHAKE_GUID))
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
}

/** The URL a WebSocket connects to: `http(s)` is read as `ws(s)`, and anything else, a fragment or a relative URL, is a SyntaxError. */
export function parseWebSocketUrl (input: unknown): URL {
  let url: URL
  try {
    url = new URL(`${input as string}`)
  } catch (error) {
    throw new DOMException(`${String(error)}`, 'SyntaxError')
  }
  if (url.protocol === 'http:') url.protocol = 'ws:'
  else if (url.protocol === 'https:') url.protocol = 'wss:'
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new DOMException('expected a ws: or wss: url', 'SyntaxError')
  if (url.hash !== '' || url.href.endsWith('#')) throw new DOMException('hash', 'SyntaxError')
  return url
}

/** The names an app may not set through the `headers` option: the request line's own, which the handshake sets itself. */
const OWN_HEADERS = new Set(['host', 'connection', 'upgrade', 'content-length', 'transfer-encoding', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions'])

export interface ConnectOptions {
  readonly protocols: readonly string[]
  readonly headers: ReadonlyArray<readonly [string, string]>
}

function protocolList (value: unknown): string[] {
  if (value === undefined || value === null) return []
  const list = typeof value === 'object' && Symbol.iterator in value ? [...value as Iterable<unknown>].map((one) => `${one as string}`) : [`${value as string}`]
  if (new Set(list).size !== list.length || list.some((one) => !HTTP_TOKEN.test(one))) {
    throw new DOMException('Invalid Sec-WebSocket-Protocol value', 'SyntaxError')
  }
  return list
}

/**
 * The second argument: a protocol, a list of them, or `{ protocols, headers }`. Node's also takes a `dispatcher`,
 * which names a connection pool this package has none of, so it is read and dropped.
 */
export function readConnectOptions (second: unknown): ConnectOptions {
  const dictionary = typeof second === 'object' && second !== null && !(Symbol.iterator in second)
  const protocols = protocolList(dictionary ? (second as { protocols?: unknown }).protocols : second)
  const given = dictionary ? (second as { headers?: HeadersInit }).headers : undefined
  const headers = given === undefined ? [] : [...new Headers(given).entries()].filter(([name]) => !OWN_HEADERS.has(name))
  return { protocols, headers }
}

/** `close(code, reason)`'s arguments as Node validates them: the code to send (1000 when only a reason is given), and the reason's bytes. */
export function checkCloseArguments (code: unknown, reason: unknown): { code: number | undefined, reason: Uint8Array } {
  let sent: number | undefined
  if (code !== undefined) {
    const number = Number(code)
    sent = Number.isNaN(number) ? 0 : Math.trunc(Math.min(Math.max(number, 0), 0xffff))
    if (sent !== 1000 && !(sent >= 3000 && sent <= 4999)) throw new DOMException('invalid code', 'InvalidAccessError')
  }
  if (reason === undefined) return { code: sent, reason: new Uint8Array(0) }
  const bytes = encoder.encode(`${reason as string}`)
  if (bytes.length > MAX_REASON_BYTES) throw new DOMException(`Reason must be less than 123 bytes; received ${bytes.length}`, 'SyntaxError')
  return { code: sent ?? 1000, reason: bytes }
}

/** The payload of a close frame: nothing for no code, else the code in two bytes and then the reason. */
export function closePayload (code: number | undefined, reason: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (code === undefined) return new Uint8Array(0)
  const out = new Uint8Array(2 + reason.length)
  out[0] = code >>> 8
  out[1] = code & 0xff
  out.set(reason, 2)
  return out
}

/** Whether a server may send `code` in a close frame: 1000 to 1014 but 1004 to 1006, and 3000 to 4999. */
function isReceivableCloseCode (code: number): boolean {
  if (code >= 1000 && code < 1015) return code !== 1004 && code !== 1005 && code !== 1006
  return code >= 3000 && code <= 4999
}

/** Reads text off the wire: a byte sequence that is not UTF-8 is a ProtocolError (1007), and a byte order mark is dropped. */
export function decodeUtf8 (bytes: Uint8Array, what: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ProtocolError(1007, what)
  }
}

/** A close frame's code (undefined when it has none) and reason, or the ProtocolError for a payload the protocol forbids. */
export function parseClosePayload (payload: Uint8Array): { code: number | undefined, reason: string } {
  if (payload.length === 0) return { code: undefined, reason: '' }
  if (payload.length === 1) throw new ProtocolError(1002, 'Received close frame with a 1-byte body.')
  const code = ((payload[0] as number) << 8) | (payload[1] as number)
  if (!isReceivableCloseCode(code)) throw new ProtocolError(1002, 'Invalid status code')
  return { code, reason: decodeUtf8(payload.subarray(2), 'Invalid UTF-8') }
}
