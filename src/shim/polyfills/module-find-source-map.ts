// `module.findSourceMap` over the files the shim's CommonJS loader evaluates, after Node 24.11.1's
// lib/internal/source_map/source_map_cache.js: while source maps are on, the loader tells `observeSourceMap` each file it is
// about to evaluate; the file's last `//# sourceMappingURL=` is read (a data URL, or a file beside it in the app's own fs)
// and `findSourceMap` answers a `SourceMap` for the file's path or file URL.
//
// Node reads that comment from the engine's own scan of the script, which sees comments and never a string. This reads
// it by pattern, with the engine's rules for what a comment may hold (see `magicComments`), so a `//# sourceMappingURL=`
// inside a string or a template literal is taken for a comment. The page's own bundle and ES modules never reach the
// loader, and `error.stack` is never rewritten: only a file the loader ran has a map here.
//
// Node's own copyright and permission notice are at the top of module-source-map.ts.

import { Buffer } from 'buffer'
import { isAbsolute } from 'path/posix'
import { readFileSync } from '../fs/fs.js'
import { loadObservers } from './module-hooks.js'
import { SourceMap, type SourceMapPayload } from './module-source-map.js'
import { getSourceMapsSupport } from './module-source-maps.js'
import { fileURLToPath, pathToFileURL } from './url.js'

interface CacheEntry {
  readonly lineLengths: number[]
  /** The decoded map with its sources made absolute; null when the map was missing or could not be read. */
  readonly data: SourceMapPayload | null
  readonly sourceMapURL: string | null
  readonly sourceURL: string | undefined
  sourceMap?: SourceMap
}

/** Maps by file URL, and by the `//# sourceURL=` of the file as well: a reload of a file replaces what it had. */
const cache = new Map<string, CacheEntry>()

/** The key of a file URL: a stack frame names a file with `'` written `%27` (the loader's `sourceUrlOf`), which `pathToFileURL` leaves as it is. */
function keyOf (url: string): string {
  return url.replace(/'/g, '%27')
}

const kLeadingProtocol = /^\w+:\/\//
const kNodeModules = /^(?:.*)[\\/]node_modules[\\/]/

/** The characters the engine's scanner counts as white space in a comment, and as the end of a line. */
const WHITESPACE = '\\t\\v\\f \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000\\ufeff'
const LINE_END = '\\n\\r\\u2028\\u2029'

/**
 * `//# name=value` or `//@ name=value`: one white-space character after the marker, the name followed at once by `=`, then
 * the value, which runs to the next white space or the end of the line. It counts when only white space follows it.
 */
const MAGIC_COMMENT = new RegExp(`//[#@][${WHITESPACE}](sourceURL|sourceMappingURL)=[${WHITESPACE}]*([^${WHITESPACE}${LINE_END}]*)([^${LINE_END}]*)`, 'g')
const ONLY_WHITESPACE = new RegExp(`^[${WHITESPACE}]*$`)

/** Whether a line of code, up to a point, is inside a string, a template literal or a comment: a `//` there is text, not a comment. */
function insideText (prefix: string): boolean {
  let quote = ''
  for (let at = 0; at < prefix.length; at++) {
    const char = prefix.charAt(at)
    if (quote !== '') {
      if (char === '\\') at++
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char
    } else if (char === '/' && prefix.charAt(at + 1) === '/') {
      return true
    } else if (char === '/' && prefix.charAt(at + 1) === '*') {
      const end = prefix.indexOf('*/', at + 2)
      if (end === -1) return true
      at = end + 1
    }
  }
  return quote !== ''
}

function lineStartBefore (source: string, index: number): number {
  let at = index
  while (at > 0 && !'\n\r\u2028\u2029'.includes(source.charAt(at - 1))) at--
  return at
}

/**
 * The last `sourceURL` and `sourceMappingURL` comments of a source, as the engine reports them: a later comment of a name
 * replaces an earlier one even when it is not valid, and a value with text after it on its line is empty. A `//#` that
 * follows code on its line inside a string or another comment is text and is skipped; one inside a template literal or a
 * block comment that spans lines is taken for a comment.
 */
export function magicComments (source: string): { readonly sourceURL: string, readonly sourceMappingURL: string } {
  let sourceURL = ''
  let sourceMappingURL = ''
  for (const match of source.matchAll(MAGIC_COMMENT)) {
    const prefix = source.slice(lineStartBefore(source, match.index), match.index)
    if (prefix.trim() !== '' && insideText(prefix)) continue
    const value = ONLY_WHITESPACE.test(match[3] as string) ? match[2] as string : ''
    if (match[1] === 'sourceURL') sourceURL = value
    else sourceMappingURL = value
  }
  return { sourceURL, sourceMappingURL }
}

function isUnderNodeModules (filename: string): boolean {
  return filename !== '' && kNodeModules.exec(filename) !== null
}

function parsedUrl (text: string): URL | null {
  try {
    return new URL(text)
  } catch {
    return null
  }
}

/** A path as a file URL, a URL as it is, anything else nothing: how Node names the file a source map belongs to. */
function normalizeReferrerURL (name: string | undefined): string | undefined {
  if (name === undefined) return undefined
  if (isAbsolute(name)) return pathToFileURL(name).href
  if (name.startsWith('file://') || parsedUrl(name) !== null) return name
  return undefined
}

/** The length of each line of a source, counting a `\r` before a `\n` and ending a line at `\n`, U+2028 and U+2029. */
function lineLengths (content: string): number[] {
  const output: number[] = []
  let lineLength = 0
  for (let i = 0; i < content.length; i++, lineLength++) {
    const codePoint = content.codePointAt(i)
    if (codePoint === 10 || codePoint === 0x2028 || codePoint === 0x2029) {
      output.push(lineLength)
      lineLength = -1
    }
  }
  output.push(lineLength)
  return output
}

/** A map's sources as absolute URLs: made of the `sourceRoot` and the source, against the map's own address. */
function sourcesToAbsolute (baseURL: string, data: SourceMapPayload): SourceMapPayload {
  data.sources = (data.sources as string[]).map((source) => {
    source = `${data.sourceRoot || ''}${source}`
    if (isAbsolute(source)) {
      return pathToFileURL(source).href
    }
    return new URL(source, baseURL).href
  })
  data.sourceRoot = ''
  return data
}

function sourceMapFromFile (mapURL: string): SourceMapPayload | null {
  try {
    const content = readFileSync(fileURLToPath(mapURL), 'utf8') as string
    const data = JSON.parse(content) as SourceMapPayload
    return sourcesToAbsolute(mapURL, data)
  } catch {
    return null
  }
}

/** `data:[<mediatype>][;base64],<data>`: only `application/json` is read, and Node cuts the data at a second comma. */
function sourceMapFromDataUrl (sourceURL: string, url: string): SourceMapPayload | null {
  const { 0: format, 1: data } = url.split(',', 2)
  const splitFormat = (format as string).split(';')
  const contentType = splitFormat[0]
  const base64 = splitFormat[splitFormat.length - 1] === 'base64'
  if (contentType === 'application/json') {
    // Outside the try, as Node has it: a base64 data URL with no data throws out of the load.
    const decodedData = base64 ? Buffer.from(data as string, 'base64').toString('utf8') : data as string
    try {
      const parsedData = JSON.parse(decodedData) as SourceMapPayload
      return sourcesToAbsolute(sourceURL, parsedData)
    } catch {
      return null
    }
  }
  return null
}

/** The map a `sourceMappingURL` names for a file: a data URL's, or the file it addresses; null for any other scheme. */
function dataFromUrl (sourceURL: string, sourceMappingURL: string): SourceMapPayload | null {
  const url = parsedUrl(sourceMappingURL)
  if (url !== null) {
    return url.protocol === 'data:' ? sourceMapFromDataUrl(sourceURL, url.pathname) : null
  }
  const mapURL = new URL(sourceMappingURL, sourceURL).href
  return sourceMapFromFile(mapURL)
}

function cacheSourceMap (filename: string, content: string, sourceURL: string, sourceMapURL: string): void {
  const support = getSourceMapsSupport()
  const file = normalizeReferrerURL(filename)
  if (file === undefined) return
  if (!support.nodeModules && isUnderNodeModules(file)) return
  const named = sourceURL === '' ? undefined : normalizeReferrerURL(sourceURL)
  const data = dataFromUrl(file, sourceMapURL)
  const entry: CacheEntry = { lineLengths: lineLengths(content), data, sourceMapURL: data === null ? sourceMapURL : null, sourceURL: named }
  cache.set(keyOf(file), entry)
  if (named !== undefined) cache.set(keyOf(named), entry)
}

/** What the loader calls for each file it is about to evaluate: while source maps are on, remember the file's map. */
export function observeSourceMap (filename: string, source: string): void {
  if (!getSourceMapsSupport().enabled) return
  const { sourceURL, sourceMappingURL } = magicComments(source)
  if (sourceMappingURL === '') return
  cacheSourceMap(filename, source, sourceURL, sourceMappingURL)
}

/** The `SourceMap` of a file the loader ran while source maps were on, from its path or file URL; `undefined` for any other, and never an error. */
export function findSourceMap (sourceURL: string): SourceMap | undefined {
  if (typeof sourceURL !== 'string') {
    return undefined
  }

  // No source maps for builtin modules.
  if (sourceURL.startsWith('node:')) {
    return undefined
  }

  if (!getSourceMapsSupport().nodeModules && isUnderNodeModules(sourceURL)) {
    return undefined
  }

  try {
    if (!kLeadingProtocol.test(sourceURL)) {
      // If the sourceURL is an invalid path, this will throw an error.
      sourceURL = pathToFileURL(sourceURL).href
    }
    const entry = cache.get(keyOf(sourceURL))
    if (entry?.data === undefined || entry.data === null) {
      return undefined
    }
    let sourceMap = entry.sourceMap
    if (sourceMap === undefined) {
      sourceMap = new SourceMap(entry.data, { lineLengths: entry.lineLengths })
      entry.sourceMap = sourceMap
    }
    return sourceMap
  } catch {
    return undefined
  }
}

// The one observer this file adds to the loader's seam: it reads the flag itself, so it stays registered whether or not source maps are on.
if (!loadObservers.includes(observeSourceMap)) loadObservers.push(observeSourceMap)
