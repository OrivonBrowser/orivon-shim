// The links of the site's files. orivon.fs has none, so these are the ones the shim keeps for Node programs (fs/links.ts,
// fs/link-changes.ts), and a Node program and a WASIX program of one site see the same: a symbolic link is an empty file
// at the link's path with an entry of its own, a hard link is several such names of one hidden file (fs/named-fs.ts leads
// each call there).

import type { FileStat } from '../../../../contracts/handles.js'
import { change, type Order } from '../../../fs/link-changes.js'
import { type StoreFs, useLinkFs } from '../../../fs/link-store.js'
import { fileAt, forgetPlain, isShared, linkAt, linkCount, loadTable, relookLink, sameFile, symbolicNames } from '../../../fs/links.js'
import { linkThrough } from '../../../fs/named-fs.js'
import type { WasiFs } from '../../../wasi/context.js'
import { fail } from './errno.js'
import type { Freshness, Stamp } from './fresh.js'
import { LIMITS } from '../limits.js'
import { statIfPresent } from './host.js'
import { changesHeard } from './seen.js'

export { fileAt, linkAt, linkCount, sameFile, symbolicNames }

/** The entry files are read and written with the same fs the kernel reaches the site's files through. */
export function linksOver (fs: StoreFs): void {
  useLinkFs(fs)
}

export async function loadLinks (): Promise<void> {
  await loadTable()
}

/**
 * The links as they are now. The table is good for as long as anything else read from the store is (fresh.ts): past that,
 * a link it follows is looked at again, and a file it took for a plain one may turn out to be a link another program made.
 */
export class Links {
  /**
   * The empty files the store was asked about and holds no link for, by the time of their last change. A link's entry is
   * there before its empty file is (fs/link-changes.ts), so the file that was seen then never becomes one: where a link
   * takes its place, that is another file, with another time, and the realm that put it there says so.
   */
  readonly #plain = new Map<string, number>()
  #heard = 0
  /** When each link was last looked at. */
  readonly #seen = new Map<string, Stamp>()

  constructor (readonly fs: WasiFs, readonly fresh: Freshness) {}

  /** The target, when the file at `key` with this `stat` is a link. */
  async targetOf (key: string, stat: FileStat): Promise<string | undefined> {
    if (!stat.isFile || stat.size !== 0) return await linkThrough(key, stat)
    if (linkAt(key) !== undefined) {
      await this.#relook(key, stat)
      return linkAt(key)
    }
    // Where names share bytes a name's own file is empty for a moment, and the store is asked each time.
    if (this.#heard !== changesHeard()) {
      this.#heard = changesHeard()
      this.#plain.clear()
    }
    if (!isShared() && this.#plain.get(key) === stat.mtimeMs) return undefined
    forgetPlain()
    const target = await linkThrough(key, stat)
    if (this.#plain.size >= LIMITS.seenPaths) this.#plain.clear()
    // 0 is what an open that emptied the file says for a time it does not know.
    if (target === undefined && stat.mtimeMs !== 0) this.#plain.set(key, stat.mtimeMs)
    return target
  }

  /** Looks again at the links at `keys` that were not looked at lately; true when one is not what it was. */
  async recheck (keys: Iterable<string>): Promise<boolean> {
    let changed = false
    for (const key of keys) {
      const before = linkAt(key)
      await this.#relook(key)
      changed ||= linkAt(key) !== before
    }
    return changed
  }

  async #relook (key: string, stat?: FileStat): Promise<void> {
    const seen = this.#seen.get(key)
    if (seen !== undefined && this.fresh.holds(seen, 0)) return
    const left = this.fresh.stamp(0)
    await relookLink(key, stat ?? await statIfPresent(this.fs, key))
    this.#seen.set(key, left)
  }
}

/** Has the store make a link or a second name, one change at a time across the site's realms. */
async function make (order: Order): Promise<void> {
  const { errno } = await change(order)
  if (errno !== undefined) fail(errno)
}

export async function createLink (key: string, target: string): Promise<void> {
  await make(['symlinking', key, target])
}

/** A second name `to` for the file at `from`, which may itself be a symbolic link. */
export async function createHardLink (from: string, to: string): Promise<void> {
  await make(['linking', from, to])
}
