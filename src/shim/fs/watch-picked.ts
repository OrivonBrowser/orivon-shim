// fs.watch in a folder or file the person picked. Other programs write there and nothing announces it, so an open watcher
// asks: every two seconds it lists what it watches and reads each entry's size and time, and what changed since the last
// look is told as `rename` (made or gone) or `change`. One look reads at most `STATS_PER_LOOK` entries, the rest at the
// next looks, so a large folder does not spend the site's call budget.

import { join } from 'path/posix'
import { pickedReaddir, pickedStat, type PickedTarget } from './picked.js'
import type { FileStat } from '../../contracts/handles.js'
import type { WatchKind } from './notices.js'

export const POLL_MS = 2000
export const STATS_PER_LOOK = 200

type Seen = Map<string, string | null>

const stampOf = (stat: FileStat): string => `${String(stat.isDirectory)}:${String(stat.size)}:${String(stat.mtimeMs)}`

/** The entries under `target`, by name from it (`''` for a watched file), folders walked when `recursive`. */
async function names (target: PickedTarget, recursive: boolean, at = ''): Promise<string[]> {
  const found: string[] = []
  for (const name of await pickedReaddir({ ...target, rel: at === '' ? target.rel : join(target.rel, at) }, 'watch')) {
    const rel = at === '' ? name : `${at}/${name}`
    found.push(rel)
    if (recursive && (await target.ops.entryStat(join(target.rel, rel)).catch(() => undefined))?.isDirectory === true) found.push(...await names(target, true, rel))
  }
  return found
}

/**
 * Looks at `target` until the returned function is called, telling `emit` of each change with the name `fs.watch` gives it.
 * The first look only records. `file` is the name a watched file is told by.
 */
export function pollPicked (target: PickedTarget, recursive: boolean, file: string, emit: (kind: WatchKind, filename: string) => void): () => void {
  let seen: Seen | undefined
  let cursor = 0
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const look = async (): Promise<void> => {
    const top = await pickedStat(target).catch(() => undefined)
    const found = top === undefined ? [] : top.isDirectory ? await names(target, recursive) : ['']
    const next: Seen = new Map(found.map((name) => [name, seen?.get(name) ?? null]))
    for (let index = 0; index < Math.min(found.length, STATS_PER_LOOK); index += 1) {
      const name = found[(cursor + index) % found.length] as string
      const stat = name === '' ? top : await target.ops.entryStat(join(target.rel, name)).catch(() => undefined)
      if (stat !== undefined) next.set(name, stampOf(stat))
    }
    cursor = found.length === 0 ? 0 : (cursor + STATS_PER_LOOK) % found.length
    if (stopped) return
    if (seen !== undefined) {
      const told = (name: string): string => name === '' ? file : name
      for (const [name, stamp] of next) {
        const before = seen.get(name)
        if (!seen.has(name)) emit('rename', told(name))
        else if (before !== null && before !== undefined && stamp !== null && before !== stamp) emit('change', told(name))
      }
      for (const name of seen.keys()) if (!next.has(name)) emit('rename', told(name))
    }
    seen = next
  }

  const run = (): void => {
    look().catch(() => {}).finally(() => {
      if (stopped) return
      timer = setTimeout(run, POLL_MS)
    })
  }
  run()
  return () => {
    stopped = true
    if (timer !== undefined) clearTimeout(timer)
  }
}
