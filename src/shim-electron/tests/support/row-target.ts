// Where a support row's member is read in a composed `electron` module: off the export for a static row, off a live
// object of the export's kind for an instance row, and down the path of a member of a member (`cookies.set`).

import { HANDED, utilityChild } from './handed-objects.js'

type Electron = Record<string, any>

/** One row, as `support-rows.ts` names it (`api`) or as `support.json` does (`module` and `member`). */
export interface RowRef {
  /** The export, or `''` for a row of an export itself. */
  readonly owner: string
  readonly member: string
  readonly kind: 'static' | 'instance' | undefined
}

const made = new WeakMap<object, Map<string, unknown>>()

/** A live object of the kind an instance row of `owner` speaks of; made once for each module. */
function instanceOf (electron: Electron, owner: string): unknown {
  const kept = made.get(electron) ?? new Map<string, unknown>()
  made.set(electron, kept)
  if (kept.has(owner)) return kept.get(owner)
  const value = electron[owner]
  let instance: unknown
  if (owner === 'webContents' && typeof value?.getAllWebContents === 'function') instance = value.getAllWebContents()[0]
  else if (owner === 'session') instance = value?.defaultSession
  else if (owner === 'webFrameMain') instance = electron.webContents?.getAllWebContents()[0]?.mainFrame
  else if (owner === 'BrowserWindow' && typeof value?.getAllWindows === 'function') instance = value.getAllWindows()[0] ?? new value()
  else if (owner === 'MenuItem') instance = new value({ label: 'item', submenu: [] })
  else if (owner === 'nativeImage') instance = value.createEmpty()
  else if (owner === 'utilityProcess') instance = utilityChild()
  else if (typeof value === 'function') {
    try { instance = new value() } catch { instance = value.prototype }
  }
  kept.set(owner, instance)
  return instance
}

/** The object the row's member is a property of, and what the member reads there; `holder` is `undefined` where the path leads nowhere. */
export function rowTarget (electron: Electron, row: RowRef): { holder: Record<string, any> | undefined, name: string, value: unknown } {
  const path = row.member.split('.')
  const name = path.pop() ?? ''
  // A member of an object the export hands out, which the export itself does not hold.
  const handed = HANDED[`${row.owner}.${path[0] ?? ''}`]
  if (handed !== undefined) path.shift()
  let holder: unknown = handed !== undefined ? handed() : row.owner === '' ? electron : row.kind === 'instance' ? instanceOf(electron, row.owner) : electron[row.owner]
  for (const segment of path) holder = holder === undefined || holder === null ? undefined : (holder as Record<string, unknown>)[segment]
  if (holder === undefined || holder === null) return { holder: undefined, name, value: undefined }
  return { holder: holder as Record<string, any>, name, value: (holder as Record<string, unknown>)[name] }
}

/** The reference of a row of `support-rows.ts`, from its `api`. */
export function refOf (row: { readonly api: string, readonly kind: 'static' | 'instance' }): RowRef {
  const dot = row.api.indexOf('.')
  return dot === -1 ? { owner: '', member: row.api, kind: row.kind } : { owner: row.api.slice(0, dot), member: row.api.slice(dot + 1), kind: row.kind }
}
