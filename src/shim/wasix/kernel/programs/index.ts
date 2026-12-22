// Finding a program: by path, or by name through PATH. The site's own files come first, then what the site serves at that
// path or at that path with `.wasm`, then, for a bare name, what `child_process.spawn` finds at the root of the site.
// Errors are execve's.
//
// A program may run a file it wrote or downloaded: the page's own JavaScript can compile any bytes already, so this is
// no new power, and compilers and package managers need it.

import { resolve } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import type { Kernel, Process, Program } from '../types.js'
import { Compiler } from './compile.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { type ProgramFiles, programFiles } from './files.js'
import { isScript, isWasm, parseShebang } from './format.js'
import { Served } from './served.js'

export const DEFAULT_PATH = '/usr/local/bin:/bin:/usr/bin'
/** Linux runs a chain of five scripts and answers ELOOP at the sixth. */
const MAX_SCRIPTS = 5
const MAX_NAME = 255

interface Finder {
  readonly files: ProgramFiles
  readonly served: Served
  readonly compiler: Compiler
}

const finders = new WeakMap<Kernel, Finder>()

function finderOf (kernel: Kernel): Finder {
  let finder = finders.get(kernel)
  if (finder === undefined) {
    const { fs, fetchFile, wasm } = kernel.options
    finder = { files: programFiles(fs), served: new Served(fetchFile), compiler: new Compiler(wasm) }
    finders.set(kernel, finder)
  }
  return finder
}

interface Found {
  readonly path: string
  readonly bytes: Uint8Array
}

/** The folders of a `PATH`, each absolute: an empty one is the current folder. */
function folders (searchPath: string, cwd: string): string[] {
  return searchPath.split(':', LIMITS.searchFolders).map((folder) => resolve(cwd, folder))
}

function refuseLongNames (path: string): void {
  if (path.length > LIMITS.pathBytes || path.split('/').some((name) => new TextEncoder().encode(name).length > MAX_NAME)) {
    throw new PathError(E.NAMETOOLONG)
  }
}

async function find (finder: Finder, name: string, cwd: string, searchPath: string | undefined, wanted: () => void): Promise<Found> {
  if (name === '') throw new PathError(E.NOENT)
  refuseLongNames(name)
  const bare = !name.includes('/')
  const searching = bare && searchPath !== undefined
  const candidates = searching ? folders(searchPath, cwd).map((folder) => resolve(folder, name)) : [resolve(cwd, name)]
  let denied = false
  for (const path of candidates) {
    wanted()
    let found
    try {
      found = await finder.files.stat(path)
    } catch (error) {
      // A file where a folder of PATH should be is passed over, as execvp passes it over.
      if (searching && error instanceof PathError && error.errno === E.NOTDIR) continue
      throw error
    }
    if (found?.kind === 'file') {
      if (name.endsWith('/')) throw new PathError(E.NOTDIR)
      return { path, bytes: await finder.files.read(path) }
    }
    if (found !== undefined) denied = true
    const served = await finder.served.find(path)
    if (served !== undefined) return served
  }
  if (bare) {
    const served = await finder.served.find(`/${name}`)
    if (served !== undefined) return served
  }
  throw new PathError(denied ? E.ACCES : E.NOENT)
}

export interface LoadOptions {
  readonly cwd: string
  /** Set to search a bare name in these folders, as `execvp` and `posix_spawnp` do. */
  readonly searchPath?: string | undefined
  readonly args: readonly string[]
  /** Throws when nobody waits for the answer any more: the search then stops. */
  readonly wanted?: () => void
}

/** A program from bytes already in hand. */
export async function programOf (kernel: Kernel, path: string, bytes: Uint8Array): Promise<Program> {
  const { module, info } = await finderOf(kernel).compiler.compile(bytes)
  return { path, module, info, bytes }
}

/** The program `name` runs and the arguments it gets: a script's are those of its interpreter. */
export async function findProgram (kernel: Kernel, name: string, options: LoadOptions): Promise<{ readonly program: Program, readonly args: readonly string[] }> {
  const finder = finderOf(kernel)
  const { cwd, wanted: stillWanted = () => {} } = options
  let { args, searchPath } = options
  // A script is handed to its interpreter under the name it was started by, or under the path PATH found it at.
  let spelled: string | undefined = name.includes('/') || searchPath === undefined ? name : undefined
  let wanted = name
  for (let scripts = 0; ; scripts++) {
    const found = await find(finder, wanted, cwd, searchPath, stillWanted)
    if (isWasm(found.bytes)) {
      return { program: await programOf(kernel, found.path, found.bytes), args }
    }
    const line = isScript(found.bytes) ? parseShebang(found.bytes) : undefined
    if (line === undefined) throw new PathError(E.NOEXEC)
    if (scripts === MAX_SCRIPTS) throw new PathError(E.LOOP)
    args = [line.interpreter, ...line.argument === undefined ? [] : [line.argument], spelled ?? found.path, ...args.slice(1)]
    wanted = spelled = line.interpreter
    searchPath ??= DEFAULT_PATH
  }
}

/** The PATH a process searches. */
export function searchPathOf (process: Process): string {
  const entry = process.env.findLast((variable) => variable.startsWith('PATH='))
  return entry === undefined ? DEFAULT_PATH : entry.slice('PATH='.length)
}

/**
 * A program the site serves as if it were a file in a folder of the process's PATH: a shell looks a command up with
 * `stat` and `access` before it runs it. Undefined anywhere else, and where the site serves no program.
 */
export async function servedProgram (kernel: Kernel, process: Process, path: string): Promise<{ readonly size: number } | undefined> {
  const wanted = resolve(process.cwd, path)
  const folder = resolve(wanted, '..')
  if (wanted === '/' || !folders(searchPathOf(process), process.cwd).includes(folder)) return undefined
  const served = await finderOf(kernel).served.find(wanted)
  return served === undefined ? undefined : { size: served.bytes.length }
}
