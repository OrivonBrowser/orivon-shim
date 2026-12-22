// Node 24.11.1's file URL conversions (`url.fileURLToPath`, `url.fileURLToPathBuffer`, `url.pathToFileURL`, from
// lib/internal/url.js and the escaping in src/node_url.cc), over the platform's `URL`: `{ windows }` on all three,
// drive letters, UNC hosts, an encoded `/` or `\` refused, the trailing slash kept, and Node's errors. The guest is
// POSIX whatever the host is, so a call without `windows` answers as Node does on Linux, and a drive letter or a UNC
// path is converted only when `{ windows: true }` asks for it. Node's primordials
// are written as the methods they call, its internal validators as this package's argument errors, and the C++
// percent-encoding of a path as `encodePathChars` below. An `http:` or `https:` address of the page's own origin, which is
// what a bundle's `import.meta.url` holds, is converted as the file at its path below the app's folder (page-file-url.ts).
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { NODE_IDENTITY } from '../node-identity.js'
import { Buffer } from './buffer.js'
import { appPathname, isOwnAddress } from './page-file-url.js'
import { posix, win32 } from './path-node.js'
import { domainToUnicode } from './url-idna.js'

/** What `fileURLToPath` reads of a URL: Node accepts anything shaped like one. */
interface FileUrlLike {
  readonly href: string
  readonly protocol: string
  readonly hostname: string
  readonly pathname: string
}

/** The one option the three functions read. */
export interface FileUrlOptions {
  windows?: boolean | undefined
}

const CHAR_LOWERCASE_A = 97
const CHAR_LOWERCASE_Z = 122
const CHAR_FORWARD_SLASH = 47
const CHAR_BACKWARD_SLASH = 92
const CHAR_COLON = 58

/** The Buffer this package hands out, which is not the type of the platform's own. */
type ShimBuffer = InstanceType<typeof Buffer>

/** Node's `isWindows`: what the platform an app's `process` names is, which is Linux whatever the host. */
const isWindows = (): boolean => (NODE_IDENTITY.platform as string) === 'win32'

/** Node's `isURL`: anything with an `href` and a `protocol` that is not a legacy `Url` (no `auth`, no `path`). */
function isURL (value: unknown): value is FileUrlLike {
  const self = value as { href?: unknown, protocol?: unknown, auth?: unknown, path?: unknown } | null | undefined
  return Boolean(self?.href && self.protocol && self.auth === undefined && self.path === undefined)
}

// The errors, each with the constructor, `code` and own properties Node gives it.

function invalidUrlScheme (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file')
}

function invalidFileUrlHost (): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_INVALID_FILE_URL_HOST', `File URL host must be "localhost" or empty on ${NODE_IDENTITY.platform}`)
}

function invalidFileUrlPath (reason: string, input: unknown): TypeError & { code: string, input: unknown } {
  return Object.assign(codedError(TypeError, 'ERR_INVALID_FILE_URL_PATH', `File URL path ${reason}`), { input })
}

function invalidUrl (input: string): TypeError & { code: string, input: string } {
  return Object.assign(codedError(TypeError, 'ERR_INVALID_URL', 'Invalid URL'), { input })
}

const ESCAPED = /[\x00-\x1f\x27\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const ESCAPED_NO_QUOTE = /[\x00-\x1f\x5c\x7f-\x9f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const NAMED_ESCAPES: Readonly<Record<number, string>> = { 8: '\\b', 9: '\\t', 10: '\\n', 12: '\\f', 13: '\\r', 39: "\\'", 92: '\\\\' }

/** A string as `util.inspect` writes it: single quotes unless it holds one and no double quote (then double, or back ticks). */
function quote (text: string): string {
  let mark = "'"
  let pattern = ESCAPED
  if (text.includes("'")) {
    if (!text.includes('"')) mark = '"'
    else if (!text.includes('`') && !text.includes('${')) mark = '`'
    if (mark !== "'") pattern = ESCAPED_NO_QUOTE
  }
  const escaped = text.replace(pattern, (char) => {
    const code = char.charCodeAt(0)
    if (code >= 0xd800 && code <= 0xdfff) return `\\u${code.toString(16)}`
    return NAMED_ESCAPES[code] ?? `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`
  })
  return `${mark}${escaped}${mark}`
}

/** `inspect` of a string value, which splits one longer than a line after each newline. */
function inspectString (text: string): string {
  if (text.length > 16 && text.length > 76) return text.split(/(?<=\n)/).map(quote).join(' +\n  ')
  return quote(text)
}

/** ERR_INVALID_ARG_VALUE for a string value: `The argument 'path' <reason>. Received '...'`, the value cut at 128 characters. */
function invalidArgValue (name: string, value: string, reason: string): TypeError & { code: string } {
  let inspected = inspectString(value)
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument '${name}' ${reason}. Received ${inspected}`)
}

// Percent-decoding. The host of a UNC path is shown as `domainToUnicode` shows it, as Node does.

const isHexCharByte = (byte: number | undefined): boolean => byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66))
const hexByteToNumber = (byte: number): number => byte >= 0x61 ? byte - 0x57 : byte >= 0x41 ? byte - 0x37 : byte - 0x30

/** The WHATWG URL standard's percent-decode: a `%` not followed by two hex digits stays as it is. */
function percentDecode (input: Uint8Array): Uint8Array {
  const output = new Uint8Array(input.length)
  let length = 0
  for (let i = 0; i < input.length; ++i) {
    const byte = input[i] as number
    if (byte !== 0x25 || !(isHexCharByte(input[i + 1]) && isHexCharByte(input[i + 2]))) {
      output[length++] = byte
    } else {
      output[length++] = (hexByteToNumber(input[i + 1] as number) << 4) | hexByteToNumber(input[i + 2] as number)
      i += 2
    }
  }
  return length === input.length ? output : output.subarray(0, length)
}

// fileURLToPath

function hasEncodedSlash (pathname: string, backslash: boolean): boolean {
  for (let n = 0; n < pathname.length; n++) {
    if (pathname[n] === '%') {
      const third = (pathname.codePointAt(n + 2) ?? 0) | 0x20
      if ((pathname[n + 1] === '2' && third === 102) || (backslash && pathname[n + 1] === '5' && third === 99)) return true
    }
  }
  return false
}

function getPathFromURLWin32 (url: FileUrlLike, hostname: string): string {
  let pathname = url.pathname
  if (hasEncodedSlash(pathname, true)) throw invalidFileUrlPath('must not include encoded \\ or / characters', url)
  pathname = pathname.replace(/\//g, '\\')
  pathname = decodeURIComponent(pathname)
  // A hostname makes it a UNC path.
  if (hostname !== '') return `\\\\${domainToUnicode(hostname)}${pathname}`
  // Otherwise it is a local path that needs a drive letter.
  const letter = (pathname.codePointAt(1) ?? 0) | 0x20
  const sep = pathname.charAt(2)
  if (letter < CHAR_LOWERCASE_A || letter > CHAR_LOWERCASE_Z || sep !== ':') throw invalidFileUrlPath('must be absolute', url)
  return pathname.slice(1)
}

function getPathFromURLPosix (url: FileUrlLike, hostname: string): string {
  if (hostname !== '') throw invalidFileUrlHost()
  const pathname = url.pathname
  if (hasEncodedSlash(pathname, false)) throw invalidFileUrlPath('must not include encoded / characters', url)
  return decodeURIComponent(pathname)
}

/**
 * The first argument of `fileURLToPath` and `fileURLToPathBuffer`: a string parsed as a URL, or a URL; anything else, or a
 * scheme but `file:`, throws. With it comes its host as WHATWG reads it: `localhost` is an empty host of a `file:` URL, as
 * ada makes it, where an engine's own parser may keep it. An object that only looks like a URL keeps the host it says.
 */
function fileUrlArgument (path: unknown): { url: FileUrlLike, hostname: string } {
  let url: unknown = path
  let parsedHere = path instanceof URL
  if (typeof path === 'string') {
    try {
      url = new URL(path)
    } catch {
      throw invalidUrl(path)
    }
    parsedHere = true
  } else if (!isURL(path)) {
    throw invalidArgType('path', 'of type string or an instance of URL', path)
  }
  // The page's own address names a file of the app: where Node is given `import.meta.url`, a bundle holds that address.
  if (isOwnAddress(url as FileUrlLike)) {
    url = new URL(`file://${appPathname(url as FileUrlLike)}`)
    parsedHere = true
  }
  if ((url as FileUrlLike).protocol !== 'file:') throw invalidUrlScheme()
  const hostname = (url as FileUrlLike).hostname
  return { url: url as FileUrlLike, hostname: parsedHere && hostname.toLowerCase() === 'localhost' ? '' : hostname }
}

/** Node's `url.fileURLToPath(path[, { windows }])`. */
export function fileURLToPath (path: string | URL, options?: FileUrlOptions): string {
  const windows = (options as FileUrlOptions | null | undefined)?.windows
  const { url, hostname } = fileUrlArgument(path)
  return (windows ?? isWindows()) ? getPathFromURLWin32(url, hostname) : getPathFromURLPosix(url, hostname)
}

function getPathBufferFromURLWin32 (url: FileUrlLike, hostname: string): ShimBuffer {
  // The bytes are decoded literally, so an encoded separator is not looked for (a Shift-JIS `%5C` is a yen sign, not a backslash).
  const pathname = url.pathname.replace(/\//g, '\\')
  const decoded = percentDecode(Buffer.from(pathname, 'utf8'))
  const decodedPathname = Buffer.from(decoded.buffer as ArrayBuffer, decoded.byteOffset, decoded.byteLength)
  if (hostname !== '') return Buffer.concat([Buffer.from('\\\\', 'ascii'), Buffer.from(domainToUnicode(hostname), 'utf8'), decodedPathname])
  const letter = (decodedPathname[1] ?? 0) | 0x20
  const sep = decodedPathname[2]
  if (letter < CHAR_LOWERCASE_A || letter > CHAR_LOWERCASE_Z || sep !== CHAR_COLON) throw invalidFileUrlPath('must be absolute', url)
  return Buffer.from(decodedPathname.buffer as ArrayBuffer, decodedPathname.byteOffset + 1, decodedPathname.length - 1)
}

function getPathBufferFromURLPosix (url: FileUrlLike, hostname: string): ShimBuffer {
  if (hostname !== '') throw invalidFileUrlHost()
  const decoded = percentDecode(Buffer.from(url.pathname, 'utf8'))
  return Buffer.from(decoded.buffer as ArrayBuffer, decoded.byteOffset, decoded.byteLength)
}

/** Node's `url.fileURLToPathBuffer(path[, { windows }])`: the path as the raw percent-decoded bytes, which a string cannot hold when they are not UTF-8. */
export function fileURLToPathBuffer (path: string | URL, options?: FileUrlOptions): ShimBuffer {
  const windows = (options as FileUrlOptions | null | undefined)?.windows
  const { url, hostname } = fileUrlArgument(path)
  return (windows ?? isWindows()) ? getPathBufferFromURLWin32(url, hostname) : getPathBufferFromURLPosix(url, hostname)
}

// pathToFileURL

/** `encodePathChars`' table: the ASCII characters below `~` that Node escapes itself, and the rest the URL parser escapes. */
const PATH_ESCAPES: Readonly<Record<string, string>> = {
  '\0': '%00', '\t': '%09', '\n': '%0A', '\r': '%0D', ' ': '%20', '"': '%22', '#': '%23', '%': '%25', '?': '%3F',
  '[': '%5B', '\\': '%5C', ']': '%5D', '^': '%5E', '|': '%7C', '~': '%7E'
}
const PATH_ESCAPE_CHARS = /[\0\t\n\r "#%?[\\\]^|~]/g
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

/** Node's `EncodePathChars` (src/node_url.cc): a path as the text after `file://`, a Windows path's backslashes made slashes. */
function encodePathChars (path: string, windows: boolean): string {
  return path.replace(LONE_SURROGATE, '\ufffd').replace(PATH_ESCAPE_CHARS, (char) => (windows && char === '\\' ? '/' : PATH_ESCAPES[char] as string))
}

/** Node's `new URL(path, hostname, kCreateURLFromWindowsPathSymbol)` and its posix twin: the URL a path names, the UNC `hostname` set on it. */
function urlFromPath (path: string, windows: boolean, original: string, hostname?: string): URL {
  let url: URL
  try {
    // A drive path has no leading `/`: `file:///C:/x` is read as a drive by every engine, where `file://C:/x` is read as a host by some.
    const encoded = encodePathChars(path, windows)
    url = new URL(`file://${encoded.startsWith('/') ? '' : '/'}${encoded}`)
  } catch {
    throw invalidUrl(original)
  }
  if (windows && hostname !== undefined) {
    url.hostname = hostname
    // Node aborts the process when the host is refused. The setter says nothing, so an empty host left for a name that
    // is neither `localhost` nor cut short by its first character (which a host setter reads as the host's end) is the refusal.
    if (url.hostname === '' && hostname !== '' && hostname.toLowerCase() !== 'localhost' && !/^[/?#]/.test(hostname)) throw invalidUrl(original)
  }
  return url
}

/** Node's `url.pathToFileURL(path[, { windows }])`: a relative path resolves against `process.cwd()`, the virtual root. */
export function pathToFileURL (filepath: string, options?: FileUrlOptions): URL {
  if (typeof filepath !== 'string') throw invalidArgType('path', 'of type string', filepath)
  const windows = (options as FileUrlOptions | null | undefined)?.windows ?? isWindows()
  const isUNC = windows && filepath.startsWith('\\\\')
  let resolved = isUNC ? filepath : (windows ? win32.resolve(filepath) : posix.resolve(filepath))
  if (isUNC || (windows && resolved.startsWith('\\\\'))) {
    // UNC path format: \\server\share\resource, also the extended \\?\UNC\server\share\resource, whose prefix is skipped.
    const prefixLength = resolved.startsWith('\\\\?\\UNC\\') ? 8 : 2
    const hostnameEndIndex = resolved.indexOf('\\', prefixLength)
    if (hostnameEndIndex === -1) throw invalidArgValue('path', resolved, 'Missing UNC resource path')
    if (hostnameEndIndex === 2) throw invalidArgValue('path', resolved, 'Empty UNC servername')
    return urlFromPath(resolved.slice(hostnameEndIndex), true, filepath, resolved.slice(prefixLength, hostnameEndIndex))
  }
  // path.resolve strips trailing slashes, so they are added back.
  const last = filepath.charCodeAt(filepath.length - 1)
  if ((last === CHAR_FORWARD_SLASH || (windows && last === CHAR_BACKWARD_SLASH)) && resolved[resolved.length - 1] !== posix.sep) resolved += '/'
  return urlFromPath(resolved, windows, filepath)
}
