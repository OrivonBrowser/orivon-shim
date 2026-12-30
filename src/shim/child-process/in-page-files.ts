// `inPage.files` and `inPage.ahead`, checked as the other options are (in-page-option.ts). A file with its `size` is there
// for the program from the start and fetched when it is first opened (../worker/later-files.ts); one without is read before
// the program runs. Several with a size may travel in one pack.

import { invalidOption } from '../arg-errors.js'
import { addressOf, hashOf, isPlace, listOf, numberOf, objectOf, pathOf, type SiteAddress, urlOf } from './in-page-checks.js'

export interface InPagePiece { readonly url: string, readonly sha256: string }

export interface InPageFile {
  readonly path: string
  /** Left out where `pieces` carry the file. One address where it has a `size`. */
  readonly url?: SiteAddress
  /** The SHA-256 of the whole file, in hex: nothing else is given. With `pieces` it only names the file: each piece's own
   * sum is what is checked, and the list is trusted to hold the pieces of this one. */
  readonly sha256: string
  readonly size?: number
  /** Milliseconds since the epoch, as `stat` answers it. */
  readonly mtime?: number
  readonly executable?: boolean
  /** A file served in parts of `size` bytes, the last one shorter, each checked by its own sum: a read fetches its parts. */
  readonly pieces?: { readonly size: number, readonly parts: readonly InPagePiece[] }
  /** What the site serves is a gzip copy, of the whole or of each piece; `size` and every `sha256` are of what it holds. */
  readonly gzip?: true
  /** The file is bytes `offset` to `offset + size` of a pack: a file in `inPage.packs`, whose sum is what is checked. */
  readonly in?: { readonly pack: string, readonly offset: number }
}

/** A file of the site that carries other files, fetched once, whole or by its pieces. The program does not see it. */
export type InPagePack = Pick<InPageFile, 'path' | 'url' | 'sha256' | 'pieces' | 'gzip'> & { readonly size: number }

const MOST_AHEAD = 100_000

function piecesOption (value: unknown, size: number, name: string): NonNullable<InPageFile['pieces']> {
  const { size: given, parts } = objectOf(name, value)
  const each = numberOf(`${name}.size`, given, 1)
  if (!Array.isArray(parts) || parts.length !== Math.ceil(size / each)) throw invalidOption(`${name}.parts`, 'one part for every piece of the file', parts)
  return { size: each, parts: parts.map((part: unknown, at) => {
    const { url, sha256 } = objectOf(`${name}.parts[${String(at)}]`, part)
    return { url: urlOf(`${name}.parts[${String(at)}].url`, url), sha256: hashOf(`${name}.parts[${String(at)}].sha256`, sha256) }
  }) }
}

/** Where a file says it lies in a pack, checked against the packs there are. */
function inOption (value: unknown, size: number, packs: ReadonlyMap<string, InPagePack>, name: string): NonNullable<InPageFile['in']> {
  const { pack, offset } = objectOf(name, value)
  const found = typeof pack === 'string' ? packs.get(pack) : undefined
  if (found === undefined) throw invalidOption(`${name}.pack`, 'the path of a pack of inPage.packs', pack)
  const from = numberOf(`${name}.offset`, offset)
  if (from + size > found.size) throw invalidOption(`${name}.offset`, `where ${String(size)} bytes lie within the pack's ${String(found.size)}`, offset)
  return { pack: found.path, offset: from }
}

export function gzipOption (value: unknown, name: string): { readonly gzip?: true } {
  if (value === undefined || value === false) return {}
  if (value !== true) throw invalidOption(`${name}.gzip`, 'of type boolean', value)
  return { gzip: true }
}

function fileOption (value: unknown, name: string, packs: ReadonlyMap<string, InPagePack>): InPageFile {
  const { path, url, sha256, size, mtime, executable, pieces, in: within, gzip } = objectOf(name, value)
  const file = { path: pathOf(name, path), sha256: hashOf(`${name}.sha256`, sha256), ...gzipOption(gzip, name) }
  if (size === undefined) {
    if (within !== undefined) throw invalidOption(`${name}.size`, 'a number of bytes where the file is in a pack', size)
    return { ...file, url: addressOf(`${name}.url`, url) }
  }
  const length = numberOf(`${name}.size`, size)
  return {
    ...file,
    size: length,
    ...(mtime === undefined ? {} : { mtime: numberOf(`${name}.mtime`, mtime) }),
    ...(executable === true ? { executable: true } : {}),
    ...(within !== undefined
      ? { in: inOption(within, length, packs, `${name}.in`) }
      : pieces === undefined ? { url: urlOf(`${name}.url`, url) } : { pieces: piecesOption(pieces, length, `${name}.pieces`) })
  }
}

export function packsOption (value: unknown): readonly InPagePack[] | undefined {
  if (value === undefined) return undefined
  const packs = listOf('inPage.packs', value).map((each, at): InPagePack => {
    const name = `inPage.packs[${String(at)}]`
    const { size, in: within } = objectOf(name, each)
    if (within !== undefined) throw invalidOption(`${name}.in`, 'left out: a pack is a file of its own', within)
    numberOf(`${name}.size`, size)
    return fileOption(each, name, new Map()) as InPagePack
  })
  if (new Set(packs.map((pack) => pack.path)).size !== packs.length) throw invalidOption('inPage.packs', 'a list with no path twice', value)
  return packs
}

export function filesOption (value: unknown, packs: readonly InPagePack[] = []): readonly InPageFile[] | undefined {
  if (value === undefined) return undefined
  const known = new Map(packs.map((pack) => [pack.path, pack]))
  return listOf('inPage.files', value).map((each, at) => fileOption(each, `inPage.files[${String(at)}]`, known))
}

/** Paths, or `path#piece`, of files or packs to fetch before the program asks for them; or whether the program's Worker reads the program and its files itself. */
export function aheadOption (value: unknown): readonly string[] | true | undefined {
  if (value === undefined || value === false) return undefined
  if (value === true) return true
  if (!Array.isArray(value) || value.length > MOST_AHEAD || !value.every(isPlace)) throw invalidOption('inPage.ahead', 'true, or a list of file paths of the start', value)
  return [...value]
}
