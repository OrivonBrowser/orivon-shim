// The one table of open files. A descriptor means the same open file to `fs.open`'s family and to `fs.openSync`'s, with
// one cursor. A file has a callback side (the FileHandle handle.ts wraps) and, where a blocking channel can hold a
// handle, a blocking side (SyncFileHandleWire) beside it. Both sides are opened when the file is opened: a second side
// found later by path would be another file after a rename or an unlink.

import type { FileHandle } from '../../contracts/handles.js'
import type { LocalCursor } from './cursor.js'
import type { NodeFileHandle } from './handle.js'
import { pageOpener, trySyncFs, type SyncFileHandleWire } from './sync-orivon.js'
import { CREATE_IN_PLACE } from './flags.js'
import { keyOf, under } from './store-keys.js'

export type { SyncFileHandleWire } from './sync-orivon.js'

export interface OpenFile {
  readonly fd: number
  /** The confined path of the file, which a rename in this realm moves (open-paths.ts): what watchers are told. */
  path: string
  /** The path no longer names this file: it was removed, or another was renamed over it. */
  detached?: boolean
  /** The name it was opened by, where `path` is a hard link's hidden file. */
  readonly name?: string | undefined
  /** Where the bytes are, when a link made them another path's (links.ts): what `stat` derives `ino` and `nlink` from. */
  identity?: string
  readonly flags: string
  readonly cursor: LocalCursor
  /** The handle of the callback and promise family. Where there is no asynchronous handle it runs the blocking one. */
  readonly handle: NodeFileHandle
  /** Where the synchronous family runs. Absent with no blocking channel (a page, a picked file). */
  readonly blocking?: SyncFileHandleWire | undefined
  /** Why the blocking channel could not open the file, when it exists and refused. */
  readonly refused?: unknown
  /** `blocking.close` has been called: it is called once. */
  blockingClosed: boolean
  /** Descriptor 0, 1 or 2, which answers a character device. */
  readonly device: boolean
}

export const openFiles = new Map<number, OpenFile>()

/** What was at `from` or inside it is at `to` now: the open files there answer `stat` as the new path does. */
export function renameOpenFiles (from: string, to: string): void {
  for (const file of openFiles.values()) {
    const at = keyOf(file.identity ?? file.path)
    if (under(at, from)) file.identity = `${to}${at.slice(from.length)}`
  }
}

let nextDescriptor = 4

/** A file the program opens never takes a number a pipe past stderr holds (../child-process/extra-pipe.ts). */
export function takeDescriptor (): number {
  const pipes = (globalThis as unknown as Record<symbol, Map<number, unknown> | undefined>)[Symbol.for('orivon.process.pipes')]
  while (pipes?.has(nextDescriptor) === true) nextDescriptor++
  return nextDescriptor++
}

/**
 * What opens a file's blocking side, or `undefined` where no channel can hold a file open for a blocked thread. A page's
 * channel has no `open`: its side is page-files.ts's.
 */
export function blockingOpener (): ((path: string, flags: string) => SyncFileHandleWire) | undefined {
  const twin = trySyncFs()
  if (twin?.open === undefined) return pageOpener()
  return (path, flags) => (twin.open as NonNullable<typeof twin.open>).call(twin, path, flags)
}

/** The flags that open the same file a second time: it must not be truncated or refused for existing. */
export function reopenFlags (flags: string): string {
  if (flags === CREATE_IN_PLACE || /^(w|xw)/.test(flags)) return 'r+'
  if (/^(ax|xa)/.test(flags)) return flags.includes('+') ? 'a+' : 'a'
  return flags
}

/** The blocking side of a file the callback side has just opened. A refusal is kept for the synchronous call that needs it. */
export function openBlockingSide (path: string, flags: string): { blocking?: SyncFileHandleWire, refused?: unknown } {
  const open = blockingOpener()
  if (open === undefined) return {}
  try {
    return { blocking: open(path, reopenFlags(flags)) }
  } catch (error) {
    return { refused: error }
  }
}

/** Closes the blocking side, once, whoever asks first. */
export function closeBlockingSide (file: OpenFile): void {
  if (file.blocking === undefined || file.blockingClosed) return
  file.blockingClosed = true
  file.blocking.close()
}

/** A FileHandle that runs a blocking side: each call runs as it is made and answers as a promise. Closing it is `closeBlockingSide`'s. */
export function handleOverBlocking (wire: SyncFileHandleWire): FileHandle {
  const unused = (): never => { throw new Error('a descriptor of openSync has no stream handles of its own') }
  return {
    id: 'blocking-file',
    closed: new Promise(() => {}),
    close: async () => {},
    read: async (options) => wire.read(options),
    write: async (options) => wire.write(options),
    stat: async () => wire.stat(),
    truncate: async (length) => { wire.truncate(length) },
    sync: async () => { wire.sync() },
    readable: unused,
    writable: unused
  }
}

/** Whether a flag string reads: everything but a write-only or append-only open. */
export function readable (flags: string): boolean { return flags.includes('+') || flags.includes('r') }
