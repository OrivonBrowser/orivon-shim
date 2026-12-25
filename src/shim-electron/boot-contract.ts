// What a build tells the boot script: the one argument of `globalThis.__orivonElectronBoot`, and the format of the
// files an app packs for the boot to write. A build tool writes the config as JSON on the line after the boot script
// and the files' index as a JSON file of the site, so both sides are held to the declarations here. The one thing in
// this file that runs is the index's parser. It imports nothing, so a build tool can load this file alone and hold
// what it wrote to it.

/** One bundle the boot loads: `iife` as a classic script, `esm` (a bundle with top-level await) through `import()`, which the boot awaits. */
export interface BundleRef {
  /** Relative to the site root, as every URL here. */
  url: string
  format: 'iife' | 'esm'
}

export interface BootConfig {
  schema: 1
  /** The one shared runtime, a classic script. */
  runtime: string
  /** The main process's bundle. A page with no main has no boot. */
  main: BundleRef
  preload: BundleRef | null
  /** The first is the tab. `require`: the page's scripts call `require`, so the boot installs `window.require`. */
  pages: { path: string, hidden: boolean, require: boolean }[]
  /**
   * Whether the first window's pages run in frames of the tab, so that a load opens another document and a reload
   * leaves main running. Left out, they do where more than one page is not hidden, or where a first load asks for
   * another page than the tab's.
   */
  pageFrames?: boolean
  /**
   * Source path as `orivon.json` lists it, to its bundle: every file the app starts with `utilityProcess.fork`, and
   * every file a process loads by path with `require` or `import()`. The app names one by the absolute path it has
   * at run time; `listedProcesses` in `utility-process.ts` is the rule by which that path finds its key here. The
   * bundle of the forked file decides its Worker: a classic one for `iife`, a module one for `esm`.
   */
  processes: Record<string, BundleRef>
  /**
   * Source path as `orivon.json` lists it, to its bundle: every script the app registers with
   * `session.registerPreloadScript`, built as the window's preload is. A path not listed is refused.
   */
  preloads?: Record<string, BundleRef> | undefined
  /**
   * The script the Worker of every utility process starts from, a classic script that also runs as a module:
   * `orivon-shim/electron/utility-process`. A build that lists no process leaves it out.
   */
  processRuntime?: string
  /** `true` while the developer's `start` serves the page: a main that opens no window is then shown in the page, not only warned of in the console. */
  dev: boolean
  /** The files the app packed: the URL of their index (a `FilesIndex`, as JSON) and the stamp that index carries. `null` for an app that packs none. The boot holds the page until the site holds `fs` for an app that packs files, and for one that packs none only when its manifest declares `fs`. */
  files: { index: string, stamp: string } | null
  /**
   * The Electron identity, set before the runtime script: `process.versions.electron` and `.chrome`, `process.type`
   * (`'renderer'`; main's own `process` answers `'browser'`) and one `Electron/<electron>` token in
   * `navigator.userAgent` as the page reads it; the `User-Agent` header a server receives is the browser's own.
   * `chrome` `''`: the Chromium the tab runs, as its user agent names it. `identify: false`: none of them is set.
   */
  identity: { electron: string, chrome: string, identify: boolean }
  /** `/orivon/app/.orivon/install/app`. */
  appPath: string
  mainDirname: string
  /** Files of the app's source tree, from `appPath`, that `require.resolve` answers though the page's files hold none of them. */
  sources?: string[]
  /** The program the app starts first, started while the page loads. */
  early?: {
    /** `orivon-electron/program-kernel.<hash>.js`: the script its Worker starts from, `orivon-shim/electron/program-kernel`. */
    kernel: string
    /** The program, from the site's root. */
    command: string
    argv0: string
    /** The arguments known before the app asks: the first is the file the program is to run. */
    args: string[]
    env: Record<string, string>
    cwd: string
    /** The descriptors past stderr that are pipes. */
    pipes: number[]
    /** The SHA-256 of the program's bytes, in hex. */
    sha256: string
    /** Files the program sees among the app's: `path` absolute, below `/orivon/app`; `url` from the site's root. */
    files: { path: string, url: string, sha256: string }[]
  }
}

/**
 * The tag of the identity script (`orivon-shim/electron/identity`), which a build places instead of the boot in a
 * page that imports `electron` and has no main, unless the app turns the identity off. It sets what
 * `BootConfig.identity` describes, with `identify` on, from these attributes of its own tag. The tag is the first
 * script of the page, ahead of every script of the page's own; a classic script by its `src`, with no `type`,
 * `async` or `defer`, and no inline script beside it:
 *
 *   <script src="/orivon-electron/identity.<hash>.js" data-orivon-electron="44.9.3" data-orivon-chrome=""></script>
 *
 * An attribute left out or empty takes the default: for `electron`, the Electron this package follows
 * (`generated/electron-exports.json`); for `chrome`, the Chromium the tab runs. The script also defines
 * `globalThis.__orivonElectronIdentity({ electron, chrome })`, which sets the identity again with other versions.
 */
export interface IdentityScriptAttributes {
  /** `process.versions.electron`, and the version of the user agent's `Electron/` token. */
  'data-orivon-electron'?: string
  /** `process.versions.chrome`. */
  'data-orivon-chrome'?: string
}

// ---- The files an app packs
//
// An Electron app reads files of its own folder by path at run time (`path.join(__dirname, '..', 'static', 'a.wav')`).
// A build packs the ones the project lists: their bytes, one file after another in the order the index lists them,
// cut into parts of at most `FILES_PART_BYTES`, each part a file of the site. Nothing lies between two files and
// nothing after the last, so the parts read in order are the files read in order, and a file may begin in one part
// and end in a later one. The boot reads the index, fetches the parts that hold a file it has to write, and writes
// each file under `BootConfig.appPath`.

/** The most bytes one part holds: 32 MiB. */
export const FILES_PART_BYTES = 32 * 1024 * 1024

/** One packed file. */
export interface PackedFile {
  /** Where the app reads it, under the app path: segments joined by `/`, none of them empty, `.` or `..`. No path is listed twice, and none is also a folder of another. */
  path: string
  /** In bytes. */
  size: number
  /** Tells one content of the file from another: a file whose hash is the one written before is not written again. A digest of the bytes, in a form of the build's choosing; the boot only compares it. */
  hash: string
  /** Which part holds the file's first byte, counted from 0 in `FilesIndex.parts`. */
  part: number
  /** Where in that part the first byte lies. An empty file names the place its first byte would have. */
  offset: number
}

/** The index of the packed files: the JSON file `BootConfig.files.index` names. */
export interface FilesIndex {
  schema: 1
  /** Names this set of files: equal to `BootConfig.files.stamp`, and different whenever any file, path or part is. */
  stamp: string
  /** The parts in order, each with its URL (relative to the site root) and its size in bytes, from 1 to `FILES_PART_BYTES`. Their sizes add up to the files' sizes. */
  parts: { url: string, size: number }[]
  /** The files, in the order their bytes lie in the parts. */
  files: PackedFile[]
}

/** What is wrong with an index `parseFilesIndex` refuses. */
export type FilesIndexReason =
  /** The text is not JSON. */
  | 'not-json'
  /** The JSON is not an object. */
  | 'not-an-object'
  /** `schema` is not 1. */
  | 'schema'
  /** `stamp` is not a string, or is empty. */
  | 'stamp'
  /** `parts` is not an array. */
  | 'parts'
  /** A part has no `url`. */
  | 'part-url'
  /** A part's `size` is not a whole number from 1 to `FILES_PART_BYTES`. */
  | 'part-size'
  /** `files` is not an array. */
  | 'files'
  /** A file's `path` is not a relative path of plain segments. */
  | 'file-path'
  /** A path is listed twice, or is also a folder of another file. */
  | 'file-twice'
  /** A file's `size` is not a whole number of bytes. */
  | 'file-size'
  /** A file has no `hash`. */
  | 'file-hash'
  /** A file's `part` and `offset` are not where its first byte lies, given the files before it. */
  | 'file-place'
  /** The files' sizes do not add up to the parts' sizes. */
  | 'bytes'

/** What `parseFilesIndex` throws. It is told by its `name` and `reason`, never by its class: a build tool and the boot each hold their own copy of this file. */
export class FilesIndexError extends Error {
  readonly reason: FilesIndexReason

  constructor (reason: FilesIndexReason, message: string) {
    super(`The index of the app's packed files ${message}.`)
    this.name = 'FilesIndexError'
    this.reason = reason
  }
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A whole number a size or a place can be. */
function isCount (value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Whether `path` is a relative path of plain segments, as a build writes one on any system. */
function isPackedPath (path: unknown): path is string {
  if (typeof path !== 'string' || path === '' || path.includes('\\') || path.includes('\0')) return false
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * Where among all the bytes the place (`part`, `offset`) lies, or `undefined` for a place no part has. A file with
 * bytes begins inside its part; an empty one may also name the part's end. With no part at all, the one place is the
 * start of part 0.
 */
function placeOf (parts: FilesIndex['parts'], starts: readonly number[], part: unknown, offset: unknown, empty: boolean): number | undefined {
  if (!isCount(part) || !isCount(offset)) return undefined
  if (parts.length === 0) return part === 0 && offset === 0 ? 0 : undefined
  const size = parts[part]?.size
  if (size === undefined || offset > size || (offset === size && !empty)) return undefined
  return (starts[part] ?? 0) + offset
}

/**
 * Reads the text of an index and answers it with every member checked, or throws a `FilesIndexError` whose `reason`
 * names the first thing wrong. A member this declaration does not have is dropped.
 */
export function parseFilesIndex (text: string): FilesIndex {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new FilesIndexError('not-json', 'is not JSON')
  }
  if (!isRecord(value)) throw new FilesIndexError('not-an-object', 'is not an object')
  if (value.schema !== 1) throw new FilesIndexError('schema', `has schema ${JSON.stringify(value.schema)}, and this package reads schema 1`)
  const { stamp } = value
  if (typeof stamp !== 'string' || stamp === '') throw new FilesIndexError('stamp', 'has no stamp, which is a string that is not empty')

  if (!Array.isArray(value.parts)) throw new FilesIndexError('parts', 'has no list of parts')
  /** Where each part begins among all the bytes, and after the loop, how many bytes the parts hold. */
  const starts: number[] = []
  let held = 0
  const parts = (value.parts as unknown[]).map((part, at) => {
    if (!isRecord(part) || typeof part.url !== 'string' || part.url === '') throw new FilesIndexError('part-url', `has no url for parts[${at}]`)
    const { url, size } = part
    if (!isCount(size) || size < 1 || size > FILES_PART_BYTES) {
      throw new FilesIndexError('part-size', `gives parts[${at}] ('${url}') the size ${JSON.stringify(size)}, and a part holds from 1 to ${FILES_PART_BYTES} bytes`)
    }
    starts.push(held)
    held += size
    return { url, size }
  })

  if (!Array.isArray(value.files)) throw new FilesIndexError('files', 'has no list of files')
  const paths = new Set<string>()
  const folders = new Set<string>()
  /** Where the next file's first byte lies among all the bytes. */
  let position = 0
  const files = (value.files as unknown[]).map((file, at) => {
    const path = isRecord(file) ? file.path : undefined
    if (!isRecord(file) || !isPackedPath(path)) {
      throw new FilesIndexError('file-path', `gives files[${at}] the path ${JSON.stringify(path)}, which is not a relative path of plain segments joined by '/'`)
    }
    const above = path.split('/').slice(0, -1).map((_segment, depth, segments) => segments.slice(0, depth + 1).join('/'))
    if (paths.has(path)) throw new FilesIndexError('file-twice', `lists '${path}' twice`)
    const clash = folders.has(path) ? path : above.find((folder) => paths.has(folder))
    if (clash !== undefined) throw new FilesIndexError('file-twice', `lists '${clash}' as a file and as a folder of another file`)
    paths.add(path)
    for (const folder of above) folders.add(folder)

    const { size, hash, part, offset } = file
    if (!isCount(size)) throw new FilesIndexError('file-size', `gives '${path}' the size ${JSON.stringify(size)}, which is not a whole number of bytes`)
    if (typeof hash !== 'string' || hash === '') throw new FilesIndexError('file-hash', `has no hash for '${path}'`)
    if (placeOf(parts, starts, part, offset, size === 0) !== position) {
      throw new FilesIndexError('file-place', `places '${path}' at offset ${JSON.stringify(offset)} of part ${JSON.stringify(part)}, and its first byte is byte ${position} of the parts read in order`)
    }
    position += size
    return { path, size, hash, part: part as number, offset: offset as number }
  })
  if (position !== held) throw new FilesIndexError('bytes', `lists files of ${position} bytes in all and parts of ${held}`)
  return { schema: 1, stamp, parts, files }
}
