// `inPage.files` and `inPage.ahead`, checked as the other options of in-page.ts are. A file with its `size` is there for
// the program from the start and fetched when it is first opened (../worker/later-files.ts); one without is read before
// the program runs.

import { invalidOption } from '../arg-errors.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'

export interface InPagePiece { readonly url: string, readonly sha256: string }

export interface InPageFile {
  readonly path: string
  /** Left out where `pieces` carry the file. */
  readonly url?: string
  /** The SHA-256 of the whole file, in hex: nothing else is given. With `pieces` it only names the file: each piece's own
   * sum is what is checked, and the list is trusted to hold the pieces of this one. */
  readonly sha256: string
  readonly size?: number
  /** Milliseconds since the epoch, as `stat` answers it. */
  readonly mtime?: number
  readonly executable?: boolean
  /** A file served in parts of `size` bytes, the last one shorter, each checked by its own sum: a read fetches its parts. */
  readonly pieces?: { readonly size: number, readonly parts: readonly InPagePiece[] }
  /** The file is bytes `offset` to `offset + size` of a pack: a file in `inPage.packs`, whose sum is what is checked. */
  readonly in?: { readonly pack: string, readonly offset: number }
}

/** A file of the site that carries other files, fetched once, whole or by its pieces. The program does not see it. */
export type InPagePack = Pick<InPageFile, 'path' | 'url' | 'sha256' | 'pieces'> & { readonly size: number }

const HEX = /^[0-9a-f]{64}$/
const MOST_AHEAD = 100_000

const originOf = (): string | undefined => (globalThis as { location?: { origin?: string } }).location?.origin

/** A path the app has for a file below its source tree, written in plain segments. */
function isAppPath (path: unknown): path is string {
  return typeof path === 'string' && path.startsWith(`${VIRTUAL_ROOT}/`) && !path.includes('\0') &&
    path.slice(VIRTUAL_ROOT.length + 1).split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

function siteUrl (url: unknown, name: string): string {
  const origin = originOf()
  if (typeof url !== 'string' || (origin !== undefined && new URL(url, origin).origin !== origin)) throw invalidOption(name, 'a path of the site, from its root', url)
  return url
}

function sum (value: unknown, name: string): string {
  if (typeof value !== 'string' || !HEX.test(value)) throw invalidOption(name, 'a SHA-256 in hex, lower case', value)
  return value
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function piecesOption (value: unknown, size: number, name: string): NonNullable<InPageFile['pieces']> {
  const { size: each, parts } = (value ?? {}) as Record<string, unknown>
  if (!isCount(each) || each === 0) throw invalidOption(`${name}.size`, 'a number of bytes above 0', each)
  if (!Array.isArray(parts) || parts.length !== Math.ceil(size / each)) throw invalidOption(`${name}.parts`, 'one part for every piece of the file', parts)
  return { size: each, parts: parts.map((part: unknown, at) => {
    const { url, sha256 } = (part ?? {}) as Record<string, unknown>
    return { url: siteUrl(url, `${name}.parts[${String(at)}].url`), sha256: sum(sha256, `${name}.parts[${String(at)}].sha256`) }
  }) }
}

/** Where a file says it lies in a pack, checked against the packs there are. */
function inOption (value: unknown, size: number, packs: ReadonlyMap<string, InPagePack>, name: string): NonNullable<InPageFile['in']> {
  const { pack, offset } = (value ?? {}) as Record<string, unknown>
  const found = typeof pack === 'string' ? packs.get(pack) : undefined
  if (found === undefined) throw invalidOption(`${name}.pack`, 'the path of a pack of inPage.packs', pack)
  if (!isCount(offset) || offset + size > found.size) throw invalidOption(`${name}.offset`, `where ${String(size)} bytes lie within the pack's ${String(found.size)}`, offset)
  return { pack: found.path, offset }
}

function fileOption (value: unknown, name: string, packs: ReadonlyMap<string, InPagePack>): InPageFile {
  if (value === null || typeof value !== 'object') throw invalidOption(name, 'of type object', value)
  const { path, url, sha256, size, mtime, executable, pieces, in: within } = value as Record<string, unknown>
  if (!isAppPath(path)) throw invalidOption(`${name}.path`, `a file's path below ${VIRTUAL_ROOT}`, path)
  const file = { path, sha256: sum(sha256, `${name}.sha256`) }
  if (size === undefined) {
    if (within !== undefined) throw invalidOption(`${name}.size`, 'a number of bytes where the file is in a pack', size)
    return { ...file, url: siteUrl(url, `${name}.url`) }
  }
  if (!isCount(size)) throw invalidOption(`${name}.size`, 'a number of bytes', size)
  if (mtime !== undefined && !isCount(mtime)) throw invalidOption(`${name}.mtime`, 'a time in milliseconds', mtime)
  return {
    ...file,
    size,
    ...(mtime === undefined ? {} : { mtime }),
    ...(executable === true ? { executable: true } : {}),
    ...(within !== undefined
      ? { in: inOption(within, size, packs, `${name}.in`) }
      : pieces === undefined ? { url: siteUrl(url, `${name}.url`) } : { pieces: piecesOption(pieces, size, `${name}.pieces`) })
  }
}

export function packsOption (value: unknown): readonly InPagePack[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw invalidOption('inPage.packs', 'an instance of Array', value)
  const packs = value.map((each: unknown, at): InPagePack => {
    const name = `inPage.packs[${String(at)}]`
    const { size, in: within } = (each ?? {}) as Record<string, unknown>
    if (within !== undefined) throw invalidOption(`${name}.in`, 'left out: a pack is a file of its own', within)
    if (!isCount(size)) throw invalidOption(`${name}.size`, 'a number of bytes', size)
    return fileOption(each, name, new Map()) as InPagePack
  })
  if (new Set(packs.map((pack) => pack.path)).size !== packs.length) throw invalidOption('inPage.packs', 'a list with no path twice', packs)
  return packs
}

export function filesOption (value: unknown, packs: readonly InPagePack[] = []): readonly InPageFile[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw invalidOption('inPage.files', 'an instance of Array', value)
  const known = new Map(packs.map((pack) => [pack.path, pack]))
  const files = value.map((each, at) => fileOption(each, `inPage.files[${String(at)}]`, known))
  if (new Set(files.map((file) => file.path)).size !== files.length) throw invalidOption('inPage.files', 'a list with no path twice', files)
  return files
}

/** Paths, or `path#piece`, of files or packs to fetch before the program asks for them; or whether the program's Worker reads the program and its files itself. */
export function aheadOption (value: unknown): readonly string[] | true | undefined {
  if (value === undefined || value === false) return undefined
  if (value === true) return true
  if (!Array.isArray(value) || value.length > MOST_AHEAD || !value.every((each) => typeof each === 'string' && isAppPath(each))) {
    throw invalidOption('inPage.ahead', 'true, or a list of file paths of the app', value)
  }
  return value as readonly string[]
}
