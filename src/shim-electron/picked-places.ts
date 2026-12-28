// Which picked folders are one place on the disk: a folder picked twice, or a folder and one inside it, gives two
// stand-in paths to one file, and the browser gives no identity to compare. It is found out before a write between
// two picks: a file with a name nobody can guess is made in the folder to be written and looked for through the
// other, then removed. What is found is remembered, so paths of related picks are read as one (`onePlace`).

import { PICKED_ROOT, resolvePickedPath } from './picked-paths.js'
import type { DirectoryHandle } from '../contracts/handles.js'

/** A folder of a pick: `dir` is its path inside the pick, `''` for the pick's own. */
export interface Spot { readonly id: string, readonly folder: DirectoryHandle, readonly dir: string }

/** `unknown`: it could not be found out (a pick that cannot be written, or a failed look). */
export type Sameness = 'same' | 'different' | 'unknown'

const MARKER = /^\.orivon-probe-[0-9a-f]{32}$/

/** Parts that are each a clean path (or empty), as one. Not `path`'s: the shim's `fs` carries this file into a sandboxed preload, which has none. */
const join = (...parts: string[]): string => parts.filter((part) => part !== '' && part !== '.').join('/')

/** Whether a listed name is the file made to find out, which an app is never shown. */
export const isMarker = (name: string): boolean => MARKER.test(name)

/** A pick's own handle under the wrapper that holds its names, where there is one: a marker is no part of them. */
export const bareHandles = new WeakMap<DirectoryHandle, DirectoryHandle>()

/** A pick found to be a folder of another, `at` inside it. */
const within = new Map<string, { id: string, at: string }>()
/** What was found of two folders that did not turn out to be related, by `pairOf`. */
const found = new Map<string, Sameness>()
const asking = new Map<string, Promise<Sameness>>()
/** Markers that could not be removed: tried again. */
const stuck = new Map<string, { folder: DirectoryHandle, path: string }>()

function rootOf (id: string): { id: string, at: string } {
  let root = id
  let at = ''
  for (let next = within.get(root); next !== undefined; next = within.get(root)) {
    at = join(next.at, at)
    root = next.id
  }
  return { id: root, at }
}

/** The stand-in path as the outermost pick that holds it names it; any other path as given. */
export function onePlace (path: string): string {
  const resolved = resolvePickedPath(path)
  if (resolved?.status !== 'pick') return path
  const root = rootOf(resolved.entry.id)
  return join(PICKED_ROOT, root.id, root.at, resolved.relative)
}

/** The path under pick `id` of `place` (a `onePlace` answer), or `undefined` where the pick does not hold it. */
export function pathIn (id: string, place: string): string | undefined {
  const root = rootOf(id)
  const base = join(PICKED_ROOT, root.id, root.at)
  if (place !== base && !place.startsWith(`${base}/`)) return undefined
  return `${PICKED_ROOT}/${id}${place.slice(base.length)}`
}

/** The id of the outermost pick that holds `id`. */
export const outermost = (id: string): string => rootOf(id).id

const placeOfSpot = (spot: Spot): string => join(PICKED_ROOT, rootOf(spot.id).id, rootOf(spot.id).at, spot.dir)

const pairOf = (a: string, b: string): string => a < b ? `${a}\n${b}` : `${b}\n${a}`

/** What is already known of two folders, with no look at the disk. */
export function knownSameness (a: Spot, b: Spot): Sameness | undefined {
  const [from, to] = [placeOfSpot(a), placeOfSpot(b)]
  if (from === to) return 'same'
  if (rootOf(a.id).id === rootOf(b.id).id) return 'different'
  return found.get(pairOf(from, to))
}

/** `a` and `b` are one folder: the pick whose path to it is the shorter is a folder inside the other. */
function relate (a: Spot, b: Spot): boolean {
  const [one, two] = [a, b].map((spot) => ({ id: rootOf(spot.id).id, parts: join(rootOf(spot.id).at, spot.dir).split('/').filter((part) => part !== '' && part !== '.') })) as [{ id: string, parts: string[] }, { id: string, parts: string[] }]
  const [outer, inner] = one.parts.length >= two.parts.length ? [one, two] : [two, one]
  const depth = outer.parts.length - inner.parts.length
  if (inner.parts.some((part, i) => part !== outer.parts[depth + i])) return false
  within.set(inner.id, { id: outer.id, at: outer.parts.slice(0, depth).join('/') })
  return true
}

async function remove (folder: DirectoryHandle, path: string): Promise<void> {
  const key = `${folder.id}\n${path}`
  try {
    await folder.rm(path)
    stuck.delete(key)
  } catch (error) {
    if (isMissing(error)) stuck.delete(key)
    else stuck.set(key, { folder, path })
  }
}

/** Tries the markers again that could not be removed. */
export async function sweepMarkers (): Promise<void> {
  for (const { folder, path } of [...stuck.values()]) await remove(folder, path)
}

function isMissing (error: unknown): boolean {
  const { code, platformCode } = error as { code?: string, platformCode?: string }
  return code === 'notFound' || platformCode === 'ENOENT'
}

function markerName (): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return `.orivon-probe-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

async function look (from: Spot, to: Spot): Promise<Sameness> {
  await sweepMarkers()
  const name = markerName()
  const made = join(to.dir, name)
  const bare = bareHandles.get(to.folder) ?? to.folder
  try {
    // Asked through the wrapper first, so it follows the writes already asked for.
    await to.folder.stat()
    await bare.writeFile(made, new Uint8Array(0))
  } catch {
    // A write that stopped part way may have left it.
    if (await bare.stat(made).then(() => true, () => false)) await remove(bare, made)
    return 'unknown'
  }
  let answer: Sameness
  try {
    await from.folder.stat(join(from.dir, name))
    answer = 'same'
  } catch (error) {
    answer = isMissing(error) ? 'different' : 'unknown'
  }
  await remove(bare, made)
  return answer
}

/**
 * Whether `from` and `to` are one folder. `to` is the folder about to be written, and the only one written to.
 * A pair is looked at once; one that could not be told is looked at again the next time.
 */
export async function sameFolder (from: Spot, to: Spot): Promise<Sameness> {
  const known = knownSameness(from, to)
  if (known !== undefined && known !== 'unknown') return known
  const key = pairOf(placeOfSpot(from), placeOfSpot(to))
  let pending = asking.get(key)
  if (pending === undefined) {
    pending = (async () => {
      let answer = await look(from, to)
      if (answer === 'same' && knownSameness(from, to) !== 'same' && !relate(from, to)) answer = 'unknown'
      if (answer !== 'same') found.set(key, answer)
      return answer
    })().finally(() => { asking.delete(key) })
    asking.set(key, pending)
  }
  return await pending
}
