// The symbolic links of the site's files. orivon.fs has none, so these are the ones the shim keeps for Node programs
// (fs/links.ts): an empty file at the link's path and an entry file of its own, so a Node program and a WASIX program of
// one site see the same links.

import type { OrivonFs } from '../../../../contracts/capability-api.js'
import type { FileStat } from '../../../../contracts/handles.js'
import { useLinkFs } from '../../../fs/link-store.js'
import {
  dropLink, dropLinksUnder, flushTable, forgetPlain, linkAt, linkTargetOf, loadTable, makeLink, moveLinks, relookLink,
  touchesLinks
} from '../../../fs/links.js'
import type { WasiFs } from '../../../wasi/context.js'
import { fail } from './errno.js'
import type { Freshness, Stamp } from './fresh.js'
import { ask, statIfPresent } from './host.js'

export { linkAt }

/** The entry files are read and written with the same fs the kernel reaches the site's files through. */
export function linksOver (fs: WasiFs): void {
  useLinkFs(fs as OrivonFs)
}

export async function loadLinks (): Promise<void> {
  await loadTable()
}

/**
 * The links as they are now. The table is good for as long as anything else read from the store is (fresh.ts): past that,
 * a link it follows is looked at again, and a file it took for a plain one may turn out to be a link another program made.
 */
export class Links {
  /** When the empty files taken for plain ones were last forgotten. */
  #read: Stamp | undefined
  /** When each link was last looked at. */
  readonly #seen = new Map<string, Stamp>()

  constructor (readonly fs: WasiFs, readonly fresh: Freshness) {}

  /** The target, when the file at `key` with this `stat` is a link. */
  async targetOf (key: string, stat: FileStat): Promise<string | undefined> {
    if (!stat.isFile || stat.size !== 0) return await linkTargetOf(key, stat)
    if (linkAt(key) !== undefined) {
      await this.#relook(key, stat)
      return linkAt(key)
    }
    if (this.#read === undefined || !this.fresh.holds(this.#read, 0)) {
      this.#read = this.fresh.stamp(0)
      forgetPlain()
    }
    return await linkTargetOf(key, stat)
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

/** The entry is made first, so another realm that finds the empty file finds its entry with it. */
export async function createLink (fs: WasiFs, key: string, target: string): Promise<void> {
  if (!await makeLink(key, target)) fail('EEXIST')
  try {
    await ask(async () => { await (await fs.open(key, 'wx')).close() })
  } catch (error) {
    dropLink(key)
    await flushTable().catch(() => {})
    throw error
  }
}

/** The links at `key` and inside it are gone. */
export async function removeLinks (key: string): Promise<void> {
  if (!touchesLinks(key)) return
  dropLinksUnder(key)
  await flushTable().catch(() => {})
}

/** A rename of `from` to `to`: its links go with it, and any that were at `to` are gone. */
export async function renameLinks (from: string, to: string): Promise<void> {
  if (!touchesLinks(from) && !touchesLinks(to)) return
  moveLinks(from, to)
  await flushTable().catch(() => {})
}
