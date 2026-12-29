// Changes the site's page, or another program of the app, made to the files: heard through the kernel's `watch` option
// while something watches, and told to the watchers with what is at the path now.

import type { Kernel } from '../types.js'
import { statIfPresent } from '../vfs/host.js'
import { changed } from '../vfs/nodes.js'
import { vfsFor } from '../vfs/index.js'
import { heardOutside } from '../vfs/seen.js'
import { placeOf, eventPath } from '../vfs/places.js'

const wired = new WeakSet<Kernel>()

export function hearOutside (kernel: Kernel): void {
  const { watch } = kernel.options
  if (watch === undefined || wired.has(kernel)) return
  wired.add(kernel)
  const vfs = vfsFor(kernel)
  vfs.events.onFirstWatch = () => {
    // Each change is looked at after the one before, so they are told in the order they were made.
    let turn: Promise<unknown> = Promise.resolve()
    return watch((path, kind) => {
      turn = turn.then(async () => {
        const place = placeOf(path === '' ? '/' : `/${path}`)
        const name = eventPath(place)
        if (place.kind !== 'files' || name === undefined) return
        const stat = place.key === '.' ? undefined : await statIfPresent(vfs.fs, place.key)
        const node = vfs.nodes.find(place.key)
        if (node !== undefined) changed(node)
        vfs.fresh.heard()
        heardOutside()
        vfs.events.outside(name, kind, stat)
      }).catch((error) => { console.error('orivon WASIX host: a change made to a watched file was not told', error) })
    })
  }
}
