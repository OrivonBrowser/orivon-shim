// The files `fs.open` holds, on a system that will not move what is open (rename-over-open.ts). A handle opened there can be
// given back and opened again under another name, its calls waiting in between, so a rename of its folder can go through.

import type { FileHandle } from '../../contracts/handles.js'
import { renameOverOpen } from './rename-over-open.js'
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
    close: async () => { await use(async (at) => { await at.close() }) },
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
      alsoClose()
      await real.close()
    },
    takeBack: async (path) => {
      try {
        real = await reopen(path)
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

/** `rename` of `from` to `to` where files held open here may stand in the way. */
export async function renameWithOpenFiles (from: string, to: string, rename: (from: string, to: string) => Promise<void>, rm: (path: string) => Promise<void>): Promise<void> {
  const given: Array<{ movable: Movable, was: string }> = []
  let moved = false
  const names = {
    rename,
    rm: async (path: string) => { await rm(path).catch(() => {}) },
    holds: (path: string) => held().some((each) => each.at === keyOf(path)),
    giveBackIn: async (folder: string) => {
      for (const each of held()) {
        if (each.at === keyOf(folder) || !under(each.at, keyOf(folder))) continue
        await each.movable.giveBack()
        given.push({ movable: each.movable, was: each.at })
      }
      return given.length > 0
    }
  }
  try {
    await renameOverOpen(names, from, to, refusedForOpen)
    moved = true
  } finally {
    for (const each of given) {
      const now = moved ? `${keyOf(to)}${each.was.slice(keyOf(from).length)}` : each.was
      await each.movable.takeBack(now).catch(() => {})
    }
  }
}
