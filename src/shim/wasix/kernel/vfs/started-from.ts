// The file a program was started from: what `/proc/<pid>/exe` leads to, where `$ORIGIN` is, and what a program that starts
// itself again starts. It is the file and not its name, as on Linux: it follows a rename, and one that is removed or
// replaced while its program runs is still there to be read and started.

import { isShimFolder } from '../../../fs/shim-folders.js'
import type { Call, Kernel, OpenFile, Process, Program } from '../types.js'
import { isErrno } from './errno.js'
import { BytesFile } from './file.js'
import { FILES_DEVICE, Filetypes, type FullFilestat } from './filestat.js'
import { isGone, noteOrigin, originOfOpen, type Origin, presentPath, shownPath } from './made/opened.js'
import { findMade } from './made/tree.js'
import type { Node, Nodes } from './nodes.js'
import type { Place } from './places.js'
import { inodeFor } from '../../../wasi/fds.js'
import type { Vfs } from './vfs.js'

/** The file at `path`, which no link is on the way to any more. */
export function originAt (vfs: Vfs, path: string, place: Place): Origin {
  if (place.kind === 'memory') return { path, node: vfs.memory(place).find(place.key) }
  if (place.kind !== 'files' || place.key === '.') return { path }
  const { key } = place
  const node = vfs.nodes.of(key)
  // The bytes of a name that is one of several lie under another, which is renamed with none of them.
  if (node.key !== key) return { path, bytes: node }
  return { path, node, followed: { root: '', key, now: () => { const now = node.key ?? node.was; return now === undefined || isShimFolder(now) ? key : now } } }
}

/** The file that a program found at `path` was started from: that of `/proc/<pid>/exe`, `/proc/<pid>/fd/N` or `/dev/fd/N` is where the link leads. */
export async function originFrom (vfs: Vfs, path: string, call: Call | undefined): Promise<Origin> {
  const found = await vfs.resolve('/', path, true, call).catch(() => undefined)
  if (found === undefined) return { path }
  const { place } = found
  let open: OpenFile | undefined
  if (call !== undefined && place.kind === 'descriptor') open = call.fds.get(place.fd)?.file
  else if (call !== undefined && place.kind === 'made') {
    const node = await findMade(call, found.path)
    open = node?.kind === 'link' ? node.file?.(call) : undefined
  }
  return (open === undefined ? undefined : originOfOpen(open)) ?? originAt(vfs, found.path, place)
}

const originOf = ({ origin, path }: Program): Origin => origin ?? { path }

/** What the link of `/proc/<pid>/exe` reads. */
export const programPath = (program: Program): string => shownPath(originOf(program))

/** Where the program's file is, for what is looked for beside it. */
export const programPlace = (program: Program): string => presentPath(originOf(program))

/** The record of the file itself, whichever of its names was found. */
export const fileOf = (origin: Origin | undefined): object | undefined => origin?.node ?? origin?.bytes

/** Whether a program of the family runs from the file whose record is `node`. */
export function isRunning (kernel: Kernel, node: object): boolean {
  for (const process of kernel.processes.values()) if (process.status === undefined && fileOf(process.program.origin) === node) return true
  return false
}

/** Has the store's record of its program's file kept for as long as `process` runs it. */
export function holdOrigin (nodesOf: () => Nodes, process: Process): void {
  const node = fileOf(process.program.origin) as Node | undefined
  if (node === undefined || !('opens' in node) || 'nlink' in node) return
  const nodes = nodesOf()
  nodes.hold(node)
  process.cleanups.add(() => { nodes.letGo(node) })
}

/** The program's file, open to be read: its bytes are the ones that run, whatever has its name by now. */
class StartedFile extends BytesFile {
  readonly #program: Program
  readonly #vfs: Vfs

  constructor (vfs: Vfs, program: Program, flags: number, rights: bigint) {
    const origin = originOf(program)
    super(program.bytes, inodeFor(presentPath(origin)), flags, rights)
    this.#program = program
    this.#vfs = vfs
    noteOrigin(this, origin)
  }

  override async stat (call?: Call): Promise<FullFilestat> {
    const { bytes } = this.#program
    const origin = originOf(this.#program)
    const path = presentPath(origin)
    const whole = (): Uint8Array => bytes
    if (!isGone(origin)) {
      try {
        return { ...await this.#vfs.stat('/', path, true, call), whole }
      } catch (error) {
        if (!isErrno(error, 'ENOENT') && !isErrno(error, 'EACCES')) throw error
      }
    }
    const ino = (origin.node as Partial<Node> | undefined)?.ino ?? inodeFor(path)
    return { dev: FILES_DEVICE, ino, filetype: Filetypes.REGULAR_FILE, size: BigInt(bytes.length), mtimNs: 0n, mode: 0o755, ...(isGone(origin) ? { nlink: 0n } : {}), whole }
  }
}

export const openProgram = (vfs: Vfs, program: Program, flags: number, rights: bigint): OpenFile => new StartedFile(vfs, program, flags, rights)
