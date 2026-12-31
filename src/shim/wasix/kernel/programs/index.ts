// Finding a program: by path, or by name through PATH. The site's own files come first, then what the site serves at that
// path or at that path with `.wasm`, then, for a bare name, what `child_process.spawn` finds at the root of the site.
// Errors are execve's.
//
// A program may run a file it wrote or downloaded, once that has the execute bit: the page's own JavaScript can compile any
// bytes already, so this is no new power, and compilers and package managers need it.

import { dirname, resolve } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import type { Call, Kernel, Program } from '../types.js'
import { Compiler } from './compile.js'
import type { Prepared } from './prepare.js'
import { E } from '../errno.js'
import { interposable } from '../../interposed.js'
import { MalformedModule } from '../../module-info.js'
import { Unknown } from '../../wasm-code.js'
import { LIMITS } from '../limits.js'
import { live } from '../call.js'
import { type ProgramFiles, programFiles } from './files.js'
import { isScript, isWasm, parseShebang } from './format.js'
import { packagedName, packagedProgramFile } from './packaged.js'
import { Recent } from './lru.js'
import { DEFAULT_PATH, folders, type Served } from './served.js'
import { vfsFor } from '../vfs/index.js'
import { placeOf } from '../vfs/places.js'
import { fileOf, originAt, originFrom, programPlace } from '../vfs/started-from.js'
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

async function find (kernel: Kernel, finder: Finder, name: string, cwd: string, searchPath: string | undefined, call: Call | undefined, library: boolean): Promise<Found> {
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
    // A link to a program that is only served: the store has the link and not the program.
    const { path: real } = await vfsFor(kernel).resolve('/', path, true, call).catch(() => ({ path }))
    const linked = real === path ? undefined : await finder.served.find(real)
    if (linked !== undefined) return { ...linked, path }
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
  return { path, module, info, bytes: compiler.held(bytes), contents: compiler.keyOf(bytes), origin: originAt(vfsFor(kernel), path, placeOf(path)) }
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

/** The file that the program a page started is to itself, and its address in the site, where those differ. */
const moved = new WeakMap<Kernel, readonly [at: string, address: string]>()

/**
 * `program` as a page starts it: to itself it is the file the page names it by, where `argv0` is a path and either that file is
 * the program (`isIt`) or no other is there. Else, and where `argv0` is but that address without its first `/`, it is at its address in the site.
 */
export async function startedAs (kernel: Kernel, program: Program, argv0: string, cwd: string, isIt: (at: string) => boolean): Promise<Program> {
  const at = resolve(cwd, argv0)
  // A command may leave out the `.wasm` of the file it names.
  const isAddress = (path: string): boolean => [path, `${path}.wasm`].includes(program.path)
  if (!argv0.includes('/') || isAddress(at)) return program
  const { files, served } = finderOf(kernel)
  // A place that cannot be looked at may hold another file.
  if (!isIt(at) && (isAddress(resolve('/', argv0)) || kernel.options.brought?.has(at) || await files.stat(at, undefined).catch(() => true))) return program
  moved.set(kernel, [at, program.path])
  served.keep(at, program.bytes)
  const started = { ...program, path: at, origin: originAt(vfsFor(kernel), at, placeOf(at)) }
  await readFromItsPath(kernel, started)
  return started
}

/** The folders beside which the libraries of `program` are: that of its file, and where the site serves it, if that is another. */
export function foldersBeside (kernel: Kernel, program: Program): readonly string[] {
  const place = programPlace(program)
  const both = moved.get(kernel)
  return (both?.[0] === place ? both : [place]).map(dirname)
}

/** Has the program a page started found by the name the page gave it (`argv0`), whether or not the site has a file of that name. */
export function nameProgram (kernel: Kernel, argv0: string | undefined, cwd: string, { path, bytes }: Program): void {
  finderOf(kernel).served.name(argv0, cwd, path, bytes)
}

/** The same program compiled with the arena. */
export async function programToShare (kernel: Kernel, program: Program): Promise<Program> {
  const { module, info } = await finderOf(kernel).compiler.compile(program.bytes, true)
  return { ...program, module, info }
}

const interposed = new WeakMap<Uint8Array, Map<string, Uint8Array>>()

/** A library whose own calls of these functions go where the loader says (interposed.ts); as it came where it cannot be rewritten. */
export async function programInterposed (kernel: Kernel, program: Program, names: readonly string[], shares: boolean): Promise<Program> {
  const { compiler } = finderOf(kernel)
  let made = interposed.get(program.bytes)
  if (made === undefined) interposed.set(program.bytes, made = new Map())
  const key = names.join('\0')
  let bytes = made.get(key)
  if (bytes === undefined) {
    try {
      bytes = interposable(program.bytes, names)
    } catch (error) {
      if (!(error instanceof Unknown || error instanceof MalformedModule)) throw error
      bytes = program.bytes
    }
    made.set(key, bytes)
  }
  const { module, info } = await compiler.compile(bytes, shares)
  return { ...program, bytes: compiler.held(bytes), contents: compiler.keyOf(bytes), module, info }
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
    const found = await find(kernel, finder, wanted, cwd, searchPath, options.call, options.library === true)
    // A script is held to it as well, and so is what it names.
    const origin = await originFrom(vfsFor(kernel), found.path, options.call)
    const file = fileOf(origin)
    if (options.library !== true && file !== undefined && vfsFor(kernel).events.writes(file)) throw new PathError(E.TXTBSY)
    if (isWasm(found.bytes)) {
      // toybox is every utility in one file, and takes the name it is started by for which of them to be.
      const utility = packagedName(found.path)
      if (utility !== undefined && packagedProgramFile(utility) === 'toybox.wasm' && args[0]?.slice(args[0].lastIndexOf('/') + 1) !== utility) {
        args = [found.path, ...args.slice(1)]
      }
      const loaded = await programOf(kernel, found.path, found.bytes, undefined, options.shares === true)
      if (found.version !== undefined) finder.read.set(found.path, { version: found.version, bytes: new WeakRef(loaded.bytes) })
      const program = { ...loaded, origin }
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
