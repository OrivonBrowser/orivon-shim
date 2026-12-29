// How a realm knows that what it remembers of a folder's names (../fs/name-lists.ts) is old. Each realm has an array of
// cells: the first counts the changes, and each of the others holds the number of the last change to a name of its group,
// where names that a disk may take for one are one. A name that comes, goes or changes is a change in every other realm of
// the page: what was listed before it is old for that name, and for what is in the folder of that name, and for no other. A
// Worker's array is shared memory which the page writes before it answers the call that made the change, so a thread in
// synchronous code sees it with its next look and no message has to arrive. The site's other tabs and its forked children
// are told on a channel, and write the cells of their own realms.
//
// Nothing here runs on a disk that tells cases apart.

import { meetingKey } from '../fs/case-names.js'
import { diskSegment, programSegment } from '../fs/disk-segment.js'
import { onWindows } from '../fs/host-system.js'
import { originChannel, type OriginChannel } from '../origin-channel.js'

/** Few enough to be 64 kB, and so many that hundreds of names change before one of them is in the group of another. */
const CELLS = 1 << 14
const CHANNEL = 'orivon.fs.names'
const CLOCK = Symbol.for('orivon.nameClock')

/** Where a Worker's `orivon` runs the calls of a realm it serves under that realm's name (orivon-client.ts). */
export const NAMES_OF = Symbol.for('orivon.namesOf')

interface Told { readonly by: string | undefined, readonly paths: readonly string[] }

export interface NameClock {
  readonly id: string
  /** The page this realm's calls go to counts its changes. */
  readonly served: boolean
  /** How many changes there were. */
  now: () => number
  /** Which of them was the last to a name that the disk may take for the one of `path`, or to one of its group. */
  at: (path: string) => number
  /** What each of `paths`, as the disk names it, leads to is another, or nothing, or new; `by` is the realm that did it, which knows. */
  changed: (paths: readonly string[], by: string | undefined) => void
  /** Another realm's cells, written from here from now on. */
  hold: (id: string, cells: Int32Array) => void
  drop: (id: string) => void
}

/** Sends a Worker's cells to the realm that serves it. */
export type SendCells = (id: string, cells: Int32Array) => void

const realm = globalThis as { [CLOCK]?: { clock?: NameClock, upstream?: SendCells } }
const kept = (): { clock?: NameClock, upstream?: SendCells } => realm[CLOCK] ??= {}

function cellOf (path: string): number {
  const slash = path.lastIndexOf('/') + 1
  const windows = onWindows()
  // A name kept apart is in the group of the one it was kept apart from.
  const key = meetingKey(path.slice(0, slash) + diskSegment(programSegment(path.slice(slash), windows, true), windows))
  let hash = 0x811c9dc5
  for (let at = 0; at < key.length; at++) hash = Math.imul(hash ^ key.charCodeAt(at), 0x01000193)
  return 1 + (hash >>> 0) % (CELLS - 1)
}

function make (upstream: SendCells | undefined): NameClock {
  const id = Math.random().toString(36).slice(2)
  const own = new Int32Array(upstream === undefined ? new ArrayBuffer(CELLS * 4) : new SharedArrayBuffer(CELLS * 4))
  const held = new Map([[id, own]])
  const move = ({ by, paths }: Told): void => {
    const places = paths.map(cellOf)
    for (const [each, cells] of held) {
      if (each === by) continue
      const nth = Atomics.add(cells, 0, 1) + 1
      for (const place of places) Atomics.store(cells, place, nth)
    }
  }
  let channel: OriginChannel<Told> | undefined
  if (upstream !== undefined) upstream(id, own)
  else if (typeof BroadcastChannel !== 'undefined') {
    channel = originChannel<Told>(CHANNEL)
    channel.onmessage = ({ data }) => { move(data) }
  }
  return {
    id,
    served: upstream !== undefined,
    now: () => Atomics.load(own, 0),
    at: (path) => Atomics.load(own, cellOf(path)),
    changed: (paths, by) => {
      if (upstream !== undefined) return
      move({ by, paths })
      channel?.postMessage({ by, paths })
    },
    hold: (other, cells) => {
      held.set(other, cells)
      upstream?.(other, cells)
    },
    drop: (other) => { held.delete(other) }
  }
}

/** The clock of this realm, made when a folder's names are first remembered here. */
export const nameClock = (): NameClock => {
  const { upstream } = kept()
  return kept().clock ??= make(upstream)
}

/** The clock, where anything has asked for one. */
export const nameClockIfAny = (): NameClock | undefined => kept().clock

/** Said by a Worker's `orivon` before its first call, where memory can be shared: the page it calls keeps the count. */
export function nameClockOver (send: SendCells): void {
  const given = kept()
  if (given.clock === undefined) given.upstream ??= send
}

const partsOf = (path: string): string[] => path.split('/').filter((part) => part !== '' && part !== '.')

/** The paths a call of `orivon.fs` made, moved or removed something at; none for any other call. */
export function pathsChanged (member: string | undefined, args: readonly unknown[]): readonly string[] {
  const [first, second] = args
  if (typeof first !== 'string') return []
  const parts = partsOf(first)
  const path = parts.join('/')
  if (member === 'rename') return [path, ...typeof second === 'string' ? [partsOf(second).join('/')] : []]
  if (member === 'rm' || member === 'rmdir') return [path]
  if (member === 'open') return typeof second === 'string' && second.includes('x') ? [path] : []
  if (member !== 'mkdir') return []
  if ((second as { recursive?: boolean } | undefined)?.recursive !== true) return [path]
  return parts.map((_, nth) => parts.slice(0, nth + 1).join('/'))
}
