// Finding a program: by path, or by name through PATH. The site's own files come first, then what the site serves at that
// path or at that path with `.wasm`, then, for a bare name, what `child_process.spawn` finds at the root of the site.
// Errors are execve's.
//
// A program may run a file it wrote or downloaded, once that has the execute bit: the page's own JavaScript can compile any
// bytes already, so this is no new power, and compilers and package managers need it.

import { resolve } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import type { Call, Kernel, Program } from '../types.js'
import { Compiler } from './compile.js'
import type { Prepared } from './prepare.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { live } from '../call.js'
import { type ProgramFiles, programFiles } from './files.js'
import { isScript, isWasm, parseShebang } from './format.js'
import { packagedName, packagedProgramFile } from './packaged.js'
import { Recent } from './lru.js'
import { DEFAULT_PATH, folders, type Served } from './served.js'
import { vfsFor } from '../vfs/index.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

export { DEFAULT_PATH, searchPathOf } from './served.js'
/** Linux runs a chain of five scripts and answers ELOOP at the sixth. */
const MAX_SCRIPTS = 5
const MAX_NAME = 255

/** How many programs are remembered by path. */
const MOST_READ = 64

interface Finder {
  readonly files: ProgramFiles
  /** What was read at a path and compiled, for as long as a program holds it: a program that starts itself again is neither read nor digested. */
  readonly read: Recent<{ readonly version: string, readonly bytes: WeakRef<Uint8Array> }>
  readonly served: Served
  readonly compiler: Compiler
}

const finders = new WeakMap<Kernel, Finder>()

function finderOf (kernel: Kernel): Finder {
  let finder = finders.get(kernel)
  if (finder === undefined) {
    const served = vfsFor(kernel).served as Served
    finder = { files: programFiles(kernel), read: new Recent(MOST_READ), served, compiler: new Compiler(kernel.options.wasm, kernel.options.casts, kernel.options.nullChecks, kernel.options.preempt) }
    finders.set(kernel, finder)
  }
  return finder
}

interface Found {
  readonly path: string
  readonly bytes: Uint8Array
  /** What the file was when it was read. */
  readonly version?: string | undefined
}

function refuseLongNames (path: string): void {
  if (path.length > LIMITS.pathBytes || path.split('/').some((name) => bytesOfText(name).length > MAX_NAME)) {
    throw new PathError(E.NAMETOOLONG)
  }
}

async function find (finder: Finder, name: string, cwd: string, searchPath: string | undefined, call: Call | undefined, library: boolean): Promise<Found> {
  if (name === '') throw new PathError(E.NOENT)
  refuseLongNames(name)
  const bare = !name.includes('/')
  const searching = bare && searchPath !== undefined
  const candidates = searching ? folders(searchPath, cwd).map((folder) => resolve(folder, name)) : [resolve(cwd, name)]
  let denied = false
  for (const path of candidates) {
    // A search for a program nobody waits for any more stops here.
    if (call !== undefined) live(call)
    let found
    try {
      found = await finder.files.stat(path, call)
    } catch (error) {
      // A file where a folder of PATH should be is passed over, as execvp passes it over.
      if (searching && error instanceof PathError && error.errno === E.NOTDIR) continue
      throw error
    }
    if (found?.kind === 'file') {
      if (name.endsWith('/')) throw new PathError(E.NOTDIR)
      // As on Linux, a file a program wrote runs once it has been made executable.
      if (!found.executable && !library) {
        denied = true
        continue
      }
      const { version, whole } = found
      const before = finder.read.get(path)
      const same = before !== undefined && before.version === version ? before.bytes.deref() : undefined
      return { path, bytes: same ?? whole?.() ?? await finder.files.read(path, call), version }
    }
    if (found !== undefined) denied = true
    const served = await finder.served.find(path)
    if (served !== undefined) return served
  }
  if (bare) {
    const served = await finder.served.find(`/${name}`)
    if (served !== undefined) return served
  }
  // Last, and never over a file that is there but may not be run: what the package carries (packaged.ts).
  if (!denied && !library) {
    for (const path of candidates) {
      const packaged = await finder.served.packaged(path)
      if (packaged !== undefined) return packaged
    }
  }
  throw new PathError(denied ? E.ACCES : E.NOENT)
}

export interface LoadOptions {
  readonly cwd: string
  /** Set to search a bare name in these folders, as `execvp` and `posix_spawnp` do. */
  readonly searchPath?: string | undefined
  readonly args: readonly string[]
  /** A library is read, not run: it needs no execute bit, as on Linux. */
  readonly library?: boolean | undefined
  /** Compiled with the arena: a library of a program that has it. */
  readonly shares?: boolean | undefined
  /** Whose descriptors `/dev/fd/N` names; without it those paths are not there. */
  readonly call?: Call | undefined
}

/** A program from bytes already in hand, `prepared` where whoever has them compiled them before. */
export async function programOf (kernel: Kernel, path: string, bytes: Uint8Array, prepared?: Prepared, shares = false): Promise<Program> {
  const { compiler } = finderOf(kernel)
  if (prepared !== undefined) compiler.adopt(bytes, prepared)
  const { module, info } = await compiler.compile(bytes, shares)
  return { path, module, info, bytes: compiler.held(bytes) }
}

/** Says that `program` was read from the file at its path, for whoever read it outside the kernel: starting itself, it is not read again. */
export async function readFromItsPath (kernel: Kernel, { path, bytes }: Program): Promise<void> {
  const { files, read } = finderOf(kernel)
  const version = (await files.stat(path, undefined).catch(() => undefined))?.version
  if (version !== undefined) read.set(path, { version, bytes: new WeakRef(bytes) })
}

/** Keeps the bytes a kernel was started with for an `exec` of the same path. */
export function keepProgram (kernel: Kernel, path: string, bytes: Uint8Array): void {
  finderOf(kernel).served.keep(path, bytes)
}

/** The same program compiled with the arena. */
export async function programToShare (kernel: Kernel, program: Program): Promise<Program> {
  const { module, info } = await finderOf(kernel).compiler.compile(program.bytes, true)
  return { ...program, module, info }
}

/** Where `path` leads through the links on its way; itself where it is only served, so nothing is there to follow. */
async function realPathOf (kernel: Kernel, path: string): Promise<string> {
  return await vfsFor(kernel).resolve('/', path, true, undefined).then((found) => found.path, () => path)
}

/** The program `name` runs and the arguments it gets: a script's are those of its interpreter. */
export async function findProgram (kernel: Kernel, name: string, options: LoadOptions): Promise<{ readonly program: Program, readonly args: readonly string[] }> {
  const finder = finderOf(kernel)
  const { cwd } = options
  let { args, searchPath } = options
  // A script is handed to its interpreter under the name it was started by, or under the path PATH found it at.
  let spelled: string | undefined = name.includes('/') || searchPath === undefined ? name : undefined
  let wanted = name
  let script: string | undefined
  for (let scripts = 0; ; scripts++) {
    const found = await find(finder, wanted, cwd, searchPath, options.call, options.library === true)
    if (isWasm(found.bytes)) {
      // toybox is every utility in one file, and takes the name it is started by for which of them to be.
      const utility = packagedName(found.path)
      if (utility !== undefined && packagedProgramFile(utility) === 'toybox.wasm' && args[0]?.slice(args[0].lastIndexOf('/') + 1) !== utility) {
        args = [found.path, ...args.slice(1)]
      }
      const exe = await realPathOf(kernel, found.path)
      const loaded = await programOf(kernel, found.path, found.bytes, undefined, options.shares === true)
      if (found.version !== undefined) finder.read.set(found.path, { version: found.version, bytes: new WeakRef(loaded.bytes) })
      const program = exe === found.path ? loaded : { ...loaded, exe }
      return { program: script === undefined ? program : { ...program, script }, args }
    }
    const line = isScript(found.bytes) ? parseShebang(found.bytes) : undefined
    if (line === undefined) throw new PathError(E.NOEXEC)
    if (scripts === MAX_SCRIPTS) throw new PathError(E.LOOP)
    script ??= spelled ?? found.path
    args = [line.interpreter, ...line.argument === undefined ? [] : [line.argument], spelled ?? found.path, ...args.slice(1)]
    wanted = spelled = line.interpreter
    searchPath ??= DEFAULT_PATH
  }
}
