// What `spawn`'s `inPage` and `setProgram` (../programs.ts) take, checked at the call as Node checks its own options.

import { invalidOption } from '../arg-errors.js'
import type { Sums } from '../worker/site-bytes.js'
import type { PageDevice } from '../wasix/kernel/input/protocol.js'
import type { PageSocket } from '../wasix/kernel/sockets/page-protocol.js'
import { addressOf, broughtPathOf, hashOf, listOf, numberOf, objectOf, pathOf, type SiteAddress, urlOf } from './in-page-checks.js'
import { devicesOption } from './in-page-devices.js'
import { aheadOption, filesOption, gzipOption, type InPageFile, type InPagePack, packsOption } from './in-page-files.js'
import { socketsOption } from './in-page-sockets.js'

export type { InPageFile, InPagePack, SiteAddress }

/** One file of an archive: `size` bytes from `offset` on. `mode` where it is not what its bytes say: 0755 for a program or a script, else 0644. */
export interface InPageArchived { readonly path: string, readonly offset: number, readonly size: number, readonly mode?: number }

/** Many files as one: fetched and checked once, and none of them copied before the program reads it. */
export interface InPageArchive { readonly url: SiteAddress, readonly sha256: string, readonly files: readonly InPageArchived[], /** The site serves a gzip copy; the sum and the places are of what it holds. */ readonly gzip?: true }

export interface InPageOption {
  /** The SHA-256 of the program's bytes, in hex: nothing else is run. */
  readonly sha256: string
  /** The SHA-256 of its pieces, by which it is checked while it comes and not after: what they say stands for `sha256`, which then only names it. */
  readonly sums?: Sums
  /** Where the site serves the program, unless that is the command itself. */
  readonly url?: SiteAddress
  /** Where the program is a file to itself and what it starts: below `/usr/`. */
  readonly path?: string
  /** Files of the site the program sees, read-only, each checked before a byte of it is given: among the app's, or below `/usr/`. */
  readonly files?: readonly InPageFile[]
  /** Files of the site that carry files of `files`, each named by their `in.pack`. */
  readonly packs?: readonly InPagePack[]
  readonly archives?: readonly InPageArchive[]
  /**
   * `true` is for the page's first start of this program: the Worker reads the program and the files itself, compiling the
   * program as it comes, and the page holds no copy. Meant for a program started once, with large files. A list says which of
   * the files with a `size`, or packs, to fetch before the program asks, as `path` or `path#piece`.
   */
  readonly ahead?: boolean | readonly string[]
  /** Unix socket paths the page serves the program, each over a MessagePort (../wasix/kernel/sockets/page-protocol.ts). */
  readonly sockets?: readonly PageSocket[]
  /** Input devices the page feeds, each over a MessagePort (../wasix/kernel/input/protocol.ts). */
  readonly devices?: readonly PageDevice[]
  /** Where the site serves a gzip copy of the program, taken where the server does not compress the program itself. */
  readonly gzip?: string
  /** The site serves the gzip copy alone, so the program itself is never asked for. */
  readonly gzipOnly?: boolean
}

/** Checked before, so that a program of tens of thousands of files is looked through once and not at each start. */
const checkedOptions = new WeakSet<object>()

function archivedOf (value: unknown, name: string): InPageArchived {
  const { path, offset, size, mode } = objectOf(name, value)
  return {
    path: pathOf(name, path),
    offset: numberOf(`${name}.offset`, offset),
    size: numberOf(`${name}.size`, size),
    ...(mode === undefined ? {} : { mode: numberOf(`${name}.mode`, mode, 0, 0o777) })
  }
}

function archiveOf (value: unknown, name: string): InPageArchive {
  const { url, sha256, files, gzip } = objectOf(name, value)
  return {
    ...gzipOption(gzip, name),
    url: addressOf(`${name}.url`, url),
    sha256: hashOf(`${name}.sha256`, sha256),
    files: listOf(`${name}.files`, files).map((file, at) => archivedOf(file, `${name}.files[${String(at)}]`))
  }
}

/** What a program's bytes were checked by, which is what they are kept as: nothing says that a list of sums and a hash beside it name the same bytes, so one that asks by the hash alone is not given what a list spoke for. */
export const checkedBy = ({ sha256, sums }: { readonly sha256: string, readonly sums?: Sums | undefined }): string => sums === undefined ? sha256 : [sums.length, sums.size, ...sums.sha256].join(' ')

function sumsOf (name: string, value: unknown): Sums {
  const { length, size, sha256 } = objectOf(name, value)
  const sums = {
    length: numberOf(`${name}.length`, length, 1),
    size: numberOf(`${name}.size`, size, 1),
    sha256: listOf(`${name}.sha256`, sha256).map((sum, at) => hashOf(`${name}.sha256[${String(at)}]`, sum))
  }
  if (sums.sha256.length !== Math.ceil(sums.length / sums.size)) throw invalidOption(`${name}.sha256`, 'a list with one SHA-256 for each piece of `size` bytes', sha256)
  return sums
}

/** No path twice, and none that is a file here and a folder there. */
function needApart (paths: readonly string[], option: string, value: unknown): void {
  const files = new Set(paths)
  if (files.size !== paths.length) throw invalidOption(option, 'a list with no path twice', value)
  const folders = new Set<string>()
  for (const path of paths) {
    for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
      const folder = path.slice(0, end)
      if (folders.has(folder)) break
      if (files.has(folder)) throw invalidOption(option, `a list with no file inside another file (${folder})`, value)
      folders.add(folder)
    }
  }
}

/** `inPage`, checked. */
export function inPageOption (value: unknown): InPageOption | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'object' && checkedOptions.has(value)) return value as InPageOption
  const { sha256, sums, url, path, files: listed, packs: bundled, archives: packed, ahead: wanted, sockets: given, devices: fed, gzip, gzipOnly } = objectOf('inPage', value)
  const packs = packsOption(bundled)
  const files = filesOption(listed, packs)
  const archives = packed === undefined ? undefined : listOf('inPage.archives', packed).map((archive, at) => archiveOf(archive, `inPage.archives[${String(at)}]`))
  const ahead = aheadOption(wanted)
  const sockets = socketsOption(given)
  const devices = devicesOption(fed)
  if (gzipOnly !== undefined && typeof gzipOnly !== 'boolean') throw invalidOption('inPage.gzipOnly', 'of type boolean', gzipOnly)
  if (gzipOnly === true && gzip === undefined) throw invalidOption('inPage.gzip', 'of type string where gzipOnly is true', gzip)
  const checked: InPageOption = {
    sha256: hashOf('inPage.sha256', sha256),
    ...(sums === undefined ? {} : { sums: sumsOf('inPage.sums', sums) }),
    ...(url === undefined ? {} : { url: addressOf('inPage.url', url) }),
    ...(path === undefined ? {} : { path: broughtPathOf('inPage.path', path) }),
    ...(files === undefined ? {} : { files }),
    ...(packs === undefined ? {} : { packs }),
    ...(archives === undefined ? {} : { archives }),
    ...(ahead === undefined ? {} : { ahead }),
    ...(sockets === undefined ? {} : { sockets }),
    ...(devices === undefined ? {} : { devices }),
    ...(gzip === undefined ? {} : { gzip: urlOf('inPage.gzip', gzip) }),
    ...(gzipOnly === true ? { gzipOnly } : {})
  }
  const archived = archives?.flatMap((archive) => archive.files.map((file) => file.path)) ?? []
  needApart([...checked.path === undefined ? [] : [checked.path], ...files?.map((file) => file.path) ?? [], ...archived],
    archived.length === 0 ? 'inPage.files' : 'inPage.archives', archived.length === 0 ? listed : packed)
  checkedOptions.add(checked)
  return checked
}
