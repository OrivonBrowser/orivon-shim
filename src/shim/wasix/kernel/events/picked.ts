// What changes in a file or folder the person picked, for a program that watches it. Any program of the computer writes there
// and nothing tells of it, so the kernel looks, as the page's own `fs.watch` does (fs/watch-picked.ts): each watched path in
// turn, every two seconds, and never more calls than leave the site's budget to the program. The first look is a part of
// making the watch: Linux tells every change made after the call has returned, and what that look finds is where they start.

import { POLL_MS, type Watcher, watchPlace } from '../../../fs/watch-picked.js'
import { PICKED_ROOT } from '../../../../shim-electron/picked-paths.js'
import type { Kernel } from '../types.js'
import { ask, statIfPresent } from '../vfs/host.js'
import { changed } from '../vfs/nodes.js'
import { vfsFor } from '../vfs/index.js'
import { eventPath, type Place } from '../vfs/places.js'
import type { Watch } from './inotify.js'

/** What one call of a look is paid with before the next look: a hundred a second at most, whatever is watched. */
const CALL_MS = 10

interface Looking { readonly watcher: Watcher, watches: number, readonly first: Promise<unknown> }

const kernels = new WeakMap<Kernel, Map<string, Looking>>()
/** The families whose watched paths are being looked at. */
const running = new WeakSet<Map<string, Looking>>()

async function looks (all: Map<string, Looking>): Promise<void> {
  if (running.has(all)) return
  running.add(all)
  while (all.size > 0) {
    const started = performance.now()
    for (const { watcher, first } of [...all.values()]) {
      await first
      const calls = await watcher.look().catch(() => 1)
      await new Promise((resolve) => { setTimeout(resolve, calls * CALL_MS) })
    }
    await new Promise((resolve) => { setTimeout(resolve, Math.max(0, POLL_MS - (performance.now() - started))) })
  }
  running.delete(all)
}

/** Looks at `place` for as long as `watch` stands, where it is one the person picked. Settles once a change made from then on is told. */
export async function watchPicked (kernel: Kernel, place: Place, watch: Watch): Promise<void> {
  const name = eventPath(place)
  if (place.kind !== 'files' || name === undefined || !place.key.startsWith(`${PICKED_ROOT.slice(1)}/`)) return
  const { key } = place
  const vfs = vfsFor(kernel)
  let all = kernels.get(kernel)
  if (all === undefined) kernels.set(kernel, all = new Map())
  const looking = all
  let one = looking.get(key)
  if (one === undefined) {
    const inside = (rel: string): string => rel === '' ? key : `${key}/${rel}`
    const watcher = watchPlace({
      list: async (rel) => await ask(async () => await vfs.fs.readdir(inside(rel))),
      stat: async (rel) => await ask(async () => await vfs.fs.stat(inside(rel)))
    }, false, '', (kind, rel) => {
      void statIfPresent(vfs.fs, inside(rel)).then((there) => {
        const node = vfs.nodes.find(inside(rel))
        if (node !== undefined) changed(node)
        vfs.fresh.heard()
        vfs.events.outside(rel === '' ? name : `${name}/${rel}`, kind, there)
      }).catch(() => {})
    })
    one = { watcher, watches: 0, first: watcher.look().catch(() => 0) }
    looking.set(key, one)
    void looks(looking)
  }
  const mine = one
  mine.watches++
  const { detach } = watch
  watch.detach = () => {
    detach()
    if (--mine.watches > 0 || looking.get(key) !== mine) return
    mine.watcher.stop()
    looking.delete(key)
  }
  await mine.first
}
