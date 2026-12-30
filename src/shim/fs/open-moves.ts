// The files `fs.open` holds, on a system that will not move what is open (rename-over-open.ts). A handle opened there can be
// given back and opened again under another name, its calls waiting in between, so a rename of its folder can go through.

import type { FileHandle } from '../../contracts/handles.js'
import { inTurn, renameOverOpen, renameOverOpenSync, type OpenNames, type OpenNamesSync } from './rename-over-open.js'
import { openFiles, type OpenFile } from './open-files.js'
import { keyOf, under } from './store-keys.js'

interface Movable {
  /** Waits for the calls under way, then closes the real handle: later calls wait for `takeBack`. */
  readonly giveBack: () => Promise<void>
  /** Opens the file again, at `path`. */
  readonly takeBack: (path: string) => Promise<void>
}

const movables = new WeakMap<FileHandle, Movable>()

/** `first`, which `reopen` can open again by another name. */
export function movable (first: FileHandle, reopen: (path: string) => Promise<FileHandle>, alsoClose: () => void = () => {}): FileHandle {
  let real = first
  let away: Promise<void> | undefined
  let back: () => void = () => {}
  let busy = 0
  let idle: (() => void) | undefined
  let closed = false
  const use = async <T>(call: (handle: FileHandle) => Promise<T>): Promise<T> => {
    while (away !== undefined) await away
    busy += 1
    try {
      return await call(real)
    } finally {
      busy -= 1
      if (busy === 0) idle?.()
    }
  }
  const handle: FileHandle = {
    id: first.id,
    closed: first.closed,
    close: async () => {
      closed = true
      // A file given back is closed already: the rename that holds it sees it was closed and leaves it so.
      if (away !== undefined) await away
      else await use(async (at) => { await at.close() })
    },
    read: async (options) => await use(async (at) => await at.read(options)),
    write: async (options) => await use(async (at) => await at.write(options)),
    stat: async () => await use(async (at) => await at.stat()),
    truncate: async (length) => { await use(async (at) => { await at.truncate(length) }) },
    sync: async () => { await use(async (at) => { await at.sync() }) },
    readable: (options) => real.readable(options),
    writable: (options) => real.writable(options)
  }
  movables.set(handle, {
    giveBack: async () => {
      away = new Promise((resolve) => { back = resolve })
      while (busy > 0) await new Promise<void>((resolve) => { idle = resolve })
      try {
        alsoClose()
      } finally {
        await real.close()
      }
    },
    takeBack: async (path) => {
      try {
        if (closed) return
        const next = await reopen(path)
        real = next
        if (!closed) return
        // Closed while it was being opened.
        try { alsoClose() } finally { await next.close() }
      } finally {
        // A file that could not be opened again fails its next call as a closed one does.
        away = undefined
        back()
      }
    }
  })
  return handle
}

/** The handle each open file was registered with, where it can move. */
const asynchronous = new WeakMap<OpenFile, Movable>()

/** Says which handle `file` was opened with, so a rename can ask it to move. */
export function heldWith (file: OpenFile, handle: FileHandle): void {
  const found = movables.get(handle)
  if (found !== undefined) asynchronous.set(file, found)
}

/** Where the bytes of an open file are. */
const bytesAt = (file: OpenFile): string => keyOf(file.identity ?? file.path)

function held (): Array<{ file: OpenFile, movable: Movable, at: string }> {
  return [...openFiles.values()].flatMap((file) => {
    const found = asynchronous.get(file)
    return found === undefined || file.detached === true ? [] : [{ file, movable: found, at: bytesAt(file) }]
  })
}

const DENIED: ReadonlySet<unknown> = new Set(['EPERM', 'EACCES', 'EBUSY', 'denied'])

export function refusedForOpen (error: unknown): boolean {
  const { code, platformCode } = (error ?? {}) as { code?: unknown, platformCode?: unknown }
  return DENIED.has(platformCode) || DENIED.has(code)
}

export interface FileNames {
  readonly rename: (from: string, to: string) => Promise<void>
  readonly rm: (path: string) => Promise<void>
  readonly stat: OpenNames['stat']
}

/**
 * `rename` of `from` to `to` where files held open here may stand in the way, one rename at a time. `moved` is run once it
 * is made, before the next rename looks at what is open. None of it takes a place in the line of `fs` calls (paths.ts),
 * which the calls waiting for a given-back file may hold to the last one.
 */
export async function renameWithOpenFiles (from: string, to: string, files: FileNames, moved: () => void): Promise<void> {
  await inTurn(async () => {
    const given: Array<{ movable: Movable, was: string }> = []
    let done = false
    const names = {
      ...files,
      holds: (path: string) => held().some((each) => each.at === keyOf(path)),
      giveBackIn: async (folder: string) => {
        const before = given.length
        for (const each of held()) {
          if (each.at === keyOf(folder) || !under(each.at, keyOf(folder)) || given.some(({ movable }) => movable === each.movable)) continue
          // Listed first: one that fails to close is opened again like the rest.
          given.push({ movable: each.movable, was: each.at })
          await each.movable.giveBack()
        }
        return given.length > before
      }
    }
    try {
      await renameOverOpen(names, from, to, refusedForOpen)
      done = true
      moved()
    } finally {
      for (const each of given) {
        const now = done ? `${keyOf(to)}${each.was.slice(keyOf(from).length)}` : each.was
        await each.movable.takeBack(now).catch(() => {})
      }
    }
  })
}

/** `renameWithOpenFiles` for `renameSync`: any file open here at `to`, `openSync`'s too, is got past; a folder's are not. */
export function renameWithOpenFilesSync (from: string, to: string, files: Omit<OpenNamesSync, 'holds'>): void {
  const holds = (path: string): boolean => [...openFiles.values()].some((file) => file.detached !== true && bytesAt(file) === keyOf(path))
  renameOverOpenSync({ ...files, holds }, from, to, refusedForOpen)
}
