// The ids of the app's frames, one set for `webFrameMain` and `webFrame`, so an id sent over IPC names the same frame
// on both sides. The main frame of a `webContents` has that contents' id; a frame below it has `id * 1000 + n`, given
// to its element at the first ask. The table hangs under a global symbol, which a frame's own copy of this module
// finds by walking up to the realm main runs in.

import type { RealmGlobal } from './seams.js'

/** A `webContents` as the table knows it. */
export interface IdOwner {
  readonly id: number
  readonly page: () => RealmGlobal | undefined
  readonly destroyed: () => boolean
}

interface Table {
  readonly owners: Set<IdOwner>
  readonly elements: WeakMap<object, number>
  readonly made: WeakMap<IdOwner, number>
  /** Frames of no `webContents` (a page with none above it). */
  alone: number
  readonly windows: WeakMap<object, number>
}

const KEY = Symbol.for('orivon.electron.frameIds')

const newTable = (): Table => ({ owners: new Set(), elements: new WeakMap(), made: new WeakMap(), alone: 0, windows: new WeakMap() })

function tableFrom (start: RealmGlobal | undefined): Table {
  let window = start as ({ [KEY]?: Table, parent?: unknown } | undefined)
  for (let depth = 0; window !== undefined && window !== null && depth < 32; depth++) {
    try {
      if (window[KEY] !== undefined) return window[KEY]
      if (window.parent === window) break
      window = window.parent as typeof window
    } catch { break }
  }
  const own = globalThis as unknown as { [KEY]?: Table }
  return own[KEY] ??= newTable()
}

/** Makes `owner`'s main frame and the frames below it known. */
export function ownFrames (owner: IdOwner): void {
  tableFrom(undefined).owners.add(owner)
}

/** The id of the frame `element` below `owner`'s page. */
export function elementFrameId (owner: IdOwner, element: object): number {
  const table = tableFrom(owner.page())
  let id = table.elements.get(element)
  if (id === undefined) {
    const n = (table.made.get(owner) ?? 0) + 1
    table.made.set(owner, n)
    id = owner.id * 1000 + n
    table.elements.set(element, id)
  }
  return id
}

export const frameToken = (id: number): string => `orivon-frame-${String(id)}`

const ownerOfPage = (table: Table, window: RealmGlobal): IdOwner | undefined =>
  [...table.owners].reverse().find((owner) => !owner.destroyed() && owner.page() === window)

/** The `webContents` whose page holds `window`, or is it. */
function ownerAbove (table: Table, window: RealmGlobal): IdOwner | undefined {
  let at = window as RealmGlobal & { parent?: RealmGlobal }
  for (let depth = 0; depth < 32; depth++) {
    const owner = ownerOfPage(table, at)
    if (owner !== undefined) return owner
    const parent = at.parent
    if (parent === undefined || parent === null || parent === at) return undefined
    at = parent
  }
  return undefined
}

/** The routing id of the frame whose window is `window`, as `webFrameMain` reads it. */
export function windowFrameId (window: RealmGlobal): number {
  const table = tableFrom(window)
  const own = ownerOfPage(table, window)
  if (own !== undefined) return own.id
  const element = (window as { frameElement?: object | null }).frameElement
  const above = ownerAbove(table, window)
  if (above !== undefined && element !== null && element !== undefined) return elementFrameId(above, element)
  let id = table.windows.get(window)
  if (id === undefined) table.windows.set(window, id = 1_000_000_000 + ++table.alone)
  return id
}
