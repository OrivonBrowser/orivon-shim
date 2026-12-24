// fs.watch in a folder or file the person picked, and a WASIX program's inotify there (wasix/kernel/events/picked.ts). Other
// programs write there and nothing announces it, so an open watcher asks: every two seconds it lists what it watches and reads each entry's size and time, and what changed is told as
// `rename` (made or gone) or `change`. One look makes at most `CALLS_PER_LOOK` calls of the pick (a listing and a stat
// count one each), so a large folder is covered over several looks and does not spend the site's call budget. The watched
// folder itself is listed at every look. A folder whose listing and time equal those of a folder above it is a link back
// to it and is not walked. A look that is refused changes nothing, except one of the watched path
// itself refused because the pick was taken back, which ends the watch: only "not found" means gone.

import { join } from 'path/posix'
import { pickedReaddir, pickedStat, stalePickError, type PickedTarget } from './picked.js'
import type { FileStat } from '../../contracts/handles.js'
import type { WatchKind } from './notices.js'

export const POLL_MS = 2000
export const CALLS_PER_LOOK = 200
/** The system follows no more links than this along a path. */
const MAX_DEPTH = 40

const stampOf = (stat: FileStat): string => `${String(stat.isDirectory)}:${String(stat.size)}:${String(stat.mtimeMs)}`

const gone = (error: unknown): boolean => {
  const { code, platformCode } = (error ?? {}) as { code?: unknown, platformCode?: unknown }
  return [code, platformCode].some((value) => value === 'ENOENT' || value === 'ENOTDIR' || value === 'notFound')
}

/** The pick is no longer the app's to read. */
const takenBack = (error: unknown): boolean => {
  const { code, orivonCode } = (error ?? {}) as { code?: unknown, orivonCode?: unknown }
  return [code, orivonCode].some((value) => value === 'denied' || value === 'closed' || value === 'revoked')
}

interface Folder { names: readonly string[], sign: string }

type Work = { readonly list: string } | { readonly stat: string }

/** How the watched place is read: `rel` is a path from it, `''` the place itself. */
export interface Place {
  readonly list: (rel: string) => Promise<readonly string[]>
  readonly stat: (rel: string) => Promise<FileStat>
}

export interface Watcher {
  /** Looks once, and answers how many calls that took. */
  readonly look: () => Promise<number>
  readonly stop: () => void
}

/**
 * Looks at `target` until the returned function is called, telling `emit` of each change with the name `fs.watch` gives it.
 * The first walk only records. `file` is the name a watched file is told by. `fail` is told the error that ends the watch.
 */
export function pollPicked (target: PickedTarget, recursive: boolean, file: string, emit: (kind: WatchKind, filename: string) => void, fail: (error: Error) => void): () => void {
  const at = (rel: string): PickedTarget => ({ ...target, rel: rel === '' ? target.rel : join(target.rel, rel) })
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const stop = (): void => {
    stopped = true
    watcher.stop()
    if (timer !== undefined) clearTimeout(timer)
  }
  const watcher = watchPlace({
    list: async (rel) => await pickedReaddir(at(rel), 'watch'),
    stat: async (rel) => rel === '' ? await pickedStat(target) : await target.ops.entryStat(join(target.rel, rel))
  }, recursive, file, emit, (error) => {
    if (!takenBack(error)) return false
    if (!stopped) { stop(); fail(stalePickError('watch', target.text)) }
    return true
  })
  const run = (): void => {
    void watcher.look().catch(() => 0).then(() => { if (!stopped) timer = setTimeout(run, POLL_MS) })
  }
  run()
  return stop
}

/** What `pollPicked` tells, one look at a time. `ends` is asked of a refusal of the place itself whether the watch is over. */
export function watchPlace (
  place: Place, recursive: boolean, file: string, emit: (kind: WatchKind, filename: string) => void, ends: (error: unknown) => boolean = () => false
): Watcher {
  /** By name from the watched folder (`''` for a watched file): the last stamp read, `null` before the first. */
  const seen = new Map<string, string | null>()
  const folders = new Map<string, Folder>()
  /** What this walk has still to do, in order, each once. */
  const queue: Work[] = []
  const queued = new Set<string>()
  let first = true
  let top: FileStat | undefined
  let stopped = false

  const enqueue = (work: Work): void => {
    const key = 'stat' in work ? `s${work.stat}` : `l${work.list}`
    if (queued.has(key)) return
    queued.add(key)
    queue.push(work)
  }

  const tell = (kind: WatchKind, name: string): void => {
    if (!first && !stopped) emit(kind, name === '' ? file : name)
  }

  const forget = (name: string): void => {
    for (const known of [...seen.keys()]) {
      if (name !== '' && known !== name && !known.startsWith(`${name}/`)) continue
      seen.delete(known)
      folders.delete(known)
      tell('rename', known)
    }
  }

  /** Whether `folder` is listed the same as one it lies in, as a link back to it is. */
  const cycles = (folder: string, sign: string): boolean => {
    for (let above = folder; above !== '';) {
      above = above.slice(0, Math.max(above.lastIndexOf('/'), 0))
      if (folders.get(above)?.sign === sign) return true
    }
    return false
  }

  /** `all` stats every entry; without it only the new ones. */
  const list = async (folder: string, mtimeMs: number, all: boolean): Promise<void> => {
    let names: readonly string[]
    try {
      names = await place.list(folder)
    } catch (error) {
      if (folder === '' && ends(error)) return
      if (gone(error) && folder !== '') forget(folder)
      return
    }
    const sign = `${String(mtimeMs)}:${[...names].sort().join('/')}`
    const depth = folder === '' ? 0 : folder.split('/').length
    const walked = depth < MAX_DEPTH && !cycles(folder, sign) ? names : []
    const child = (name: string): string => folder === '' ? name : `${folder}/${name}`
    const before = folders.get(folder)?.names ?? []
    folders.set(folder, { names: walked, sign })
    const now = new Set(walked)
    for (const name of before) if (!now.has(name)) forget(child(name))
    for (const name of walked) {
      const rel = child(name)
      if (!seen.has(rel)) {
        seen.set(rel, null)
        tell('rename', rel)
        enqueue({ stat: rel })
      } else if (all) {
        enqueue({ stat: rel })
      }
    }
  }

  const stat = async (name: string): Promise<void> => {
    if (!seen.has(name)) return
    let found: FileStat
    try {
      found = await place.stat(name)
    } catch (error) {
      if (gone(error)) forget(name)
      return
    }
    const before = seen.get(name)
    const stamp = stampOf(found)
    seen.set(name, stamp)
    if (before !== null && before !== undefined && before !== stamp) tell('change', name)
    if (recursive && found.isDirectory) enqueue({ list: name })
  }

  /** The watched path itself: listed, or for a watched file compared. */
  const lookAtTop = async (): Promise<boolean> => {
    try {
      top = await place.stat('')
    } catch (error) {
      if (ends(error)) return false
      if (gone(error)) { forget(''); folders.clear(); queue.length = 0; queued.clear(); return true }
      return false
    }
    if (!top.isDirectory) {
      const before = seen.get('')
      if (before === undefined) tell('rename', '')
      else if (before !== stampOf(top)) tell('change', '')
      seen.set('', stampOf(top))
    }
    return true
  }

  const look = async (): Promise<number> => {
    let calls = 1
    if (!await lookAtTop() || stopped) return calls
    if (top?.isDirectory === true) {
      calls += 1
      // With nothing left of the last walk, a new one begins: every entry is looked at again.
      await list('', top.mtimeMs, queue.length === 0)
    }
    while (queue.length > 0 && calls < CALLS_PER_LOOK && !stopped) {
      const work = queue.shift() as Work
      queued.delete('stat' in work ? `s${work.stat}` : `l${work.list}`)
      calls += 1
      if ('stat' in work) await stat(work.stat)
      else await list(work.list, Number(seen.get(work.list)?.split(':')[2] ?? 0), true)
    }
    // Every entry has been met once when nothing waits: from then on what differs is told.
    if (queue.length === 0) first = false
    return calls
  }

  return { look, stop: () => { stopped = true } }
}
