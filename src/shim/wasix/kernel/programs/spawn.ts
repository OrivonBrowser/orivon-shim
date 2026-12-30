// `posix_spawn`: a copy of the caller's descriptors, changed by the file actions in order, then the program in a new
// process of the same family.

import { resolve } from 'path/posix'
import { PathError } from '../../../wasi/fds.js'
import { type GuestMemory, unsigned } from '../../../wasi/memory.js'
import { filesCalls } from '../calls/files.js'
import { TAKES_TERMINAL } from '../calls/files-path.js'
import { takeOpened } from '../jobs/tty.js'
import { TtyFile } from '../pty/tty-file.js'
import { Right } from '../vfs/positioned.js'
import type { Call, DescriptorTable, Kernel, Process } from '../types.js'
import { answered, scratch } from './as-child.js'
import { E } from '../errno.js'
import { pathText } from './arguments.js'
import { willCreate } from '../meta/create.js'
import { SIGNAL_MOST } from '../signals.js'

const OP = { CLOSE: 0, DUP2: 1, OPEN: 2, CHDIR: 3, FCHDIR: 4 } as const
const OP_SIZE = 56
const MAX_ACTIONS = 4096
const MAX_DISPOSITIONS = 256
const MODE_SAID = 0x8000
const DISPOSITION = { DEFAULT: 0, IGNORE: 1 } as const

export interface FileAction {
  readonly op: number
  readonly fd: number
  readonly source: number
  readonly path: string
  readonly lookup: number
  readonly oflags: number
  readonly rightsBase: bigint
  readonly rightsInheriting: bigint
  readonly fdflags: number
  readonly fdflagsExt: number
  /** The mode of the file an open may make; undefined from a program whose C library says none. */
  readonly mode?: number | undefined
}

export function fileActions (memory: GuestMemory, ptr: number, count: number): FileAction[] {
  if (unsigned(ptr) === 0) return []
  const many = unsigned(count)
  if (many > MAX_ACTIONS) throw new PathError(E['2BIG'])
  return Array.from({ length: many }, (_, index) => {
    const at = unsigned(ptr) + index * OP_SIZE
    memory.bytes(at, OP_SIZE)
    const op = memory.readU8(at)
    const named = op === OP.OPEN || op === OP.CHDIR
    return {
      op,
      fd: memory.readU32(at + 4),
      source: memory.readU32(at + 8),
      path: named ? pathText(memory, memory.readU32(at + 12), memory.readU32(at + 16)) : '',
      lookup: memory.readU32(at + 20),
      oflags: memory.readU16(at + 24),
      rightsBase: memory.readU64(at + 32),
      rightsInheriting: memory.readU64(at + 40),
      fdflags: memory.readU16(at + 48),
      fdflagsExt: memory.readU16(at + 50),
      // In the structure's padding, marked, so that the zeros of an earlier C library say nothing.
      mode: (memory.readU16(at + 52) & MODE_SAID) !== 0 ? memory.readU16(at + 52) & 0o7777 : undefined
    }
  })
}

/** The signals the child starts ignoring: the caller's own, changed by what `posix_spawn` asked for, in order. */
export function ignoredSignals (memory: GuestMemory, ptr: number, count: number, inherited: ReadonlySet<number>): Set<number> {
  const ignored = new Set(inherited)
  if (unsigned(ptr) === 0) return ignored
  const many = unsigned(count)
  if (many > MAX_DISPOSITIONS) throw new PathError(E.INVAL)
  for (let index = 0; index < many; index++) {
    const signal = memory.readU8(unsigned(ptr) + index * 2)
    const disposition = memory.readU8(unsigned(ptr) + index * 2 + 1)
    if (signal > SIGNAL_MOST) throw new PathError(E.INVAL)
    if (disposition === DISPOSITION.IGNORE) ignored.add(signal)
    else if (disposition === DISPOSITION.DEFAULT) ignored.delete(signal)
    else throw new PathError(E.INVAL)
  }
  return ignored
}

/**
 * The preopen a path lies under and the rest of the path: how the C library turns an absolute path into the two that
 * `path_open` takes.
 */
function underPreopen (fds: DescriptorTable, path: string): readonly [number, string] {
  let best: { fd: number, name: string } | undefined
  for (const [fd, { name: preopenName }] of fds.preopens) {
    if (!preopenName.startsWith('/')) continue
    const name = preopenName.endsWith('/') ? preopenName : `${preopenName}/`
    if (!`${path}/`.startsWith(name) || (best !== undefined && name.length <= best.name.length)) continue
    best = { fd, name }
  }
  if (best === undefined) throw new PathError(E.NOENT)
  return [best.fd, path.slice(best.name.length) || '.']
}

async function open (call: Call, fds: DescriptorTable, cwd: string, action: FileAction): Promise<void> {
  const [dir, rest] = underPreopen(fds, resolve(cwd, action.path))
  const inside = scratch(call, fds, cwd)
  const [path, length] = inside.text(rest)
  const result = inside.place()
  if (action.mode !== undefined) willCreate(inside.call.thread, action.mode)
  await answered(filesCalls.path_open2, inside.call, dir, action.lookup & ~TAKES_TERMINAL, path, length, action.oflags, action.rightsBase,
    action.rightsInheriting, action.fdflags, action.fdflagsExt, result)
  // The file opens at the lowest free number, and is then moved to the one asked for, closing what was there.
  const opened = inside.read(result)
  if (opened !== action.fd) await fds.move(opened, action.fd)
}

/** The terminals the actions opened, once the child has the session it was to have: it opened them, not its parent. */
export function takeOpenedTerminals (kernel: Kernel, child: Process, actions: readonly FileAction[]): void {
  for (const action of actions) {
    if (action.op !== OP.OPEN || (action.lookup & TAKES_TERMINAL) === 0 || (action.rightsBase & Right.FD_READ) === 0n) continue
    const file = child.fds.get(action.fd)?.file
    if (file instanceof TtyFile) takeOpened(kernel, child, file.tty)
  }
}

/** Applies the actions to the child's table; answers the folder the child starts in. */
export async function applyActions (call: Call, actions: readonly FileAction[], fds: DescriptorTable, from: string): Promise<string> {
  let cwd = from
  for (const action of actions) {
    switch (action.op) {
      case OP.CLOSE: {
        const entry = fds.get(action.fd)
        // Closing what is not open is nothing, and the folders a program starts with stay open, as Wasmer keeps them.
        if (entry !== undefined && !(entry.preopenName !== undefined && action.fd > 2)) await fds.close(action.fd)
        break
      }
      case OP.DUP2: {
        const source = fds.need(action.source)
        if (action.source === action.fd) source.closeOnExec = false
        else {
          await fds.set(action.fd, source.file, { closeOnExec: false })
          if (source.rights !== undefined) fds.need(action.fd).rights = source.rights
        }
        break
      }
      case OP.OPEN:
        await open(call, fds, cwd, action)
        break
      case OP.CHDIR: {
        const inside = scratch(call, fds, cwd)
        const [path, length] = inside.text(action.path)
        await answered(filesCalls.chdir, inside.call, path, length)
        cwd = inside.cwd()
        break
      }
      case OP.FCHDIR: {
        const { file } = fds.need(action.fd)
        if (file.kind !== 'directory' || !('path' in file) || typeof file.path !== 'string') throw new PathError(E.NOTDIR)
        cwd = file.path
        break
      }
      default:
        throw new PathError(E.INVAL)
    }
  }
  return cwd
}
