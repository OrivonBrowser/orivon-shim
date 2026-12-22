// The site's root folder, which `orivon.fs` will not list: an empty file named after each first-level name the shim has
// seen is kept in `.orivon-shim-root/`, and root-list.ts reads those names back. One file a name, so two realms never lose
// each other's. Every change the shim announces (notices.ts) marks or forgets a name, and a `stat` or `readdir` under a
// name marks it, so a site whose files are older than the index fills it in as it reads them.
//
// A name is written once in a realm. A realm that removes one tells the others, over a BroadcastChannel, so that they
// write it again when they next make it. Where the synchronous channel is there and there is no document (a Worker, which
// may never return to its event loop) the mark is written before the call returns; a page writes it behind the call.

import { getOrivon } from '../orivon-global.js'
import { fsQueue, retryLimited } from '../limit-retry.js'
import { trySyncFs } from './sync-orivon.js'

export const ROOT_INDEX_DIR = '.orivon-shim-root'

/** The shim's own folders at the root, which no listing shows. */
export const HIDDEN_AT_ROOT: ReadonlySet<string> = new Set([ROOT_INDEX_DIR, '.orivon-shim-links'])

const CHANNEL_NAME = 'orivon.fs.root'
const EMPTY = new Uint8Array(0)

const known = new Set<string>()
let pending: Promise<void> = Promise.resolve()
let channel: BroadcastChannel | undefined
let attempted = false

/** The names this realm has marked or been told of, which a listing adds to what the folder holds: a mark still on its way counts. */
export function knownRootNames (): readonly string[] { return [...known] }

/** The first component of a confined path, `undefined` for the root itself, a path that leaves it and the shim's own folders. */
function firstName (confined: string): { readonly name: string, readonly whole: boolean } | undefined {
  const parts = confined.split('/').filter((part) => part !== '' && part !== '.')
  const name = parts[0]
  if (name === undefined || name === '..' || confined.startsWith('/') || HIDDEN_AT_ROOT.has(name)) return undefined
  return { name, whole: parts.length === 1 }
}

function open (): BroadcastChannel | undefined {
  if (attempted) return channel
  attempted = true
  if (typeof BroadcastChannel === 'undefined') return undefined
  channel = new BroadcastChannel(CHANNEL_NAME)
  ;(channel as { unref?: () => void }).unref?.()
  channel.onmessage = (event: MessageEvent<{ readonly gone: string }>) => { known.delete(event.data.gone) }
  return channel
}

/** The synchronous channel to write through at once, where this realm has one and no document. */
function writer (): ReturnType<typeof trySyncFs> {
  return typeof document === 'undefined' ? trySyncFs() : undefined
}

function queue (run: () => Promise<void>): void {
  pending = pending.then(run).catch(() => {})
}

const asked = async (run: () => Promise<unknown>): Promise<unknown> => await fsQueue(async () => await retryLimited(run))

const markPath = (name: string): string => `${ROOT_INDEX_DIR}/${name}`

/** A change at `confined`: its first-level name is there. */
export function markRoot (confined: string): void {
  const found = firstName(confined)
  if (found === undefined || known.has(found.name)) return
  const { name } = found
  known.add(name)
  open()
  try {
    const twin = writer()
    if (twin !== undefined) {
      twin.mkdir(ROOT_INDEX_DIR, { recursive: true })
      twin.writeFile(markPath(name), EMPTY)
      return
    }
  } catch {
    // Refused (the budget, or no twin after all): write it behind the call.
  }
  queue(async () => {
    try {
      const fs = getOrivon().fs
      await asked(async () => { await fs.mkdir(ROOT_INDEX_DIR, { recursive: true }) })
      await asked(async () => { await fs.writeFile(markPath(name), EMPTY) })
    } catch {
      known.delete(name)
    }
  })
}

/** `name` is gone from the root: drop its mark, as a listing does for one it finds with nothing behind it. */
export function dropRootName (name: string): void {
  known.delete(name)
  open()?.postMessage({ gone: name })
  try {
    const twin = writer()
    if (twin !== undefined) { twin.rm(markPath(name)); return }
  } catch {
    // Not there, or refused: asked again behind the call.
  }
  queue(async () => {
    try { await asked(async () => { await getOrivon().fs.rm(markPath(name)) }) } catch { /* never marked */ }
  })
}

/**
 * `confined` was removed or renamed away. Only a first-level path takes its mark with it, and only a mark this realm
 * wrote is removed here: one left by an earlier visit is dropped when a listing finds nothing behind it.
 */
export function forgetRoot (confined: string): void {
  const found = firstName(confined)
  if (found?.whole !== true) return
  if (known.has(found.name)) dropRootName(found.name)
  else open()?.postMessage({ gone: found.name })
}

/** Resolves once the marks this realm has queued are written. */
export async function rootMarksWritten (): Promise<void> { await pending }
