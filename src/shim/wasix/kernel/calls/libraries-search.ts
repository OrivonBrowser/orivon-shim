// Finding a library and everything it needs: where each name is looked for, in what order, and what is read. A library
// is a file of the site's own or one it serves, found as a program is.

import { basename, dirname, resolve } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import { E } from '../errno.js'
import { live } from '../call.js'
import { MAIN_HANDLE } from '../../guest/dynamic/log.js'
import { usesArena } from '../shared/program.js'
import type { Call, Kernel, Program } from '../types.js'

/** Where a name with no slash in it is looked for after `LD_LIBRARY_PATH` and the asking module's runtime path. */
const SYSTEM_PATH = ['/lib', '/usr/lib', '/usr/local/lib']
const MOST_LIBRARIES = 256
/** The parts of glibc a program may name: all of them are in the program itself. */
export const SYSTEM_LIBRARIES = /^(ld-linux[\w.-]*|lib(anl|c|crypt|dl|m|nsl|pthread|resolv|rt|util))\.so(\.\d+)?$/

export class LibraryFailure extends Error {}

export interface Found {
  readonly handle: number
  program: Program
  /** The libraries it was linked with, by handle. */
  readonly needs: readonly number[]
  preload?: boolean | undefined
}

/** What is already known: names and paths of libraries loaded or about to be. */
export interface Known {
  readonly names: Map<string, number>
  readonly paths: Map<string, number>
  next: number
  /** The handles of what is loaded. */
  readonly held: { has: (handle: number) => boolean }
}

/** The C library takes a number past 65536 for RTLD_NEXT, so the handles of closed libraries are given again, the oldest first. */
const MOST_HANDLES = 1 << 15

function newHandle (known: Known): number {
  do {
    if (known.next >= MOST_HANDLES) known.next = MAIN_HANDLE + 1
    known.next++
  } while (known.held.has(known.next - 1))
  return known.next - 1
}

export interface Request {
  readonly cwd: string
  readonly libraryPath: readonly string[]
  readonly runtimePath: readonly string[]
  /** The folder of the module that asks, for `$ORIGIN`; a program's own file may be in one and served from another. */
  readonly origins: readonly string[]
  /** The call that asks: a search nobody waits for any more stops. */
  readonly call?: Call
}

async function read (kernel: Kernel, path: string, request: Request): Promise<Program | undefined> {
  const { cwd, call } = request
  try {
    // A thread started later gets the module compiled here, so it has to be rewritten as the loading thread's own is.
    const shares = call !== undefined && usesArena(call.process.program)
    return (await kernel.loadProgram(path, { cwd, args: [], call, library: true, shares })).program
  } catch (error) {
    if (error instanceof PathError && (error.errno === E.NOENT || error.errno === E.NOTDIR)) return undefined
    // Found, and no engine here reads it: the reason is what the program or its person is told.
    if (error instanceof PathError && error.errno === E.NOEXEC) {
      throw new LibraryFailure(`${path}: ${error.message.startsWith('WASI path error') ? 'not a WebAssembly module' : error.message}`)
    }
    throw error
  }
}

function candidates (name: string, request: Request): string[] {
  const absolute = (path: string): string => resolve(request.cwd, path)
  if (name.includes('/')) return [absolute(name)]
  const runtime = request.runtimePath.flatMap((entry) => request.origins.map((origin) => entry.replace(/^\$(ORIGIN|\{ORIGIN\})/, origin)))
  // An empty entry of the library path is looked in at the root, as the reference does when LD_LIBRARY_PATH is unset.
  return [...request.libraryPath, ...runtime, ...SYSTEM_PATH].map((folder) => folder === '' ? name : resolve(absolute(folder), name))
}

/** The path a file is at, and the file: `x.so` may be there as `x.wasm`. */
async function locate (kernel: Kernel, name: string, request: Request): Promise<Program> {
  const tried = candidates(name, request)
  for (const path of tried) {
    const variants = path.endsWith('.so') ? [path, `${path.slice(0, -3)}.wasm`] : [path]
    for (const variant of variants) {
      if (request.call !== undefined) live(request.call)
      const program = await read(kernel, variant.startsWith('/') ? variant : `/${variant}`, request)
      if (program !== undefined) return program
    }
  }
  throw new LibraryFailure(`Failed to find shared library ${name}: ${name.includes('/') ? 'entry not found' : tried.map((path) => `\n    ${path}: entry not found`).join('')}`)
}

/**
 * The handle of `name`, loading what it needs first: each library once, and a cycle goes back to the one it began with.
 * `plan` collects the new ones in the order they are to be placed.
 */
export async function plan (kernel: Kernel, name: string, request: Request, known: Known, found: Found[], pending: Map<string, number> = new Map()): Promise<number> {
  const bare = !name.includes('/')
  const named = bare ? known.names.get(name) : undefined
  if (named !== undefined) return named
  const program = await locate(kernel, name, request)
  const loaded = known.paths.get(program.path)
  if (loaded !== undefined) return loaded
  const closing = pending.get(program.path)
  if (closing !== undefined) return closing
  const dynamic = program.info.dynamic
  if (dynamic === undefined) throw new LibraryFailure('Module is not a dynamic library')
  if (pending.size + found.length >= MOST_LIBRARIES) throw new LibraryFailure(`too many libraries at ${name}`)
  const handle = newHandle(known)
  pending.set(program.path, handle)
  const needs: number[] = []
  try {
    for (const needed of dynamic.needed) {
      needs.push(await plan(kernel, needed, { ...request, runtimePath: dynamic.runtimePath, origins: [dirname(program.path)] }, known, found, pending))
    }
  } finally {
    pending.delete(program.path)
  }
  known.paths.set(program.path, handle)
  known.names.set(bare ? name : basename(name), handle)
  found.push({ handle, program, needs })
  return handle
}
