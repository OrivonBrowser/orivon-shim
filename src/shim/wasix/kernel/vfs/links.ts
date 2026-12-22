// The symbolic links of the site's files. orivon.fs has none, so these are the ones the shim keeps for Node programs
// (fs/links.ts): an empty file at the link's path and an entry file of its own, so a Node program and a WASIX program of
// one site see the same links.

import type { OrivonFs } from '../../../../contracts/capability-api.js'
import type { FileStat } from '../../../../contracts/handles.js'
import { useLinkFs } from '../../../fs/link-store.js'
import {
  dropLink, dropLinksUnder, flushTable, linkAt, linkTargetOf, loadTable, makeLink, moveLinks, touchesLinks
} from '../../../fs/links.js'
import type { WasiFs } from '../../../wasi/context.js'
import { fail } from './errno.js'
import { ask } from './host.js'

export { linkAt }

/** The entry files are read and written with the same fs the kernel reaches the site's files through. */
export function linksOver (fs: WasiFs): void {
  useLinkFs(fs as OrivonFs)
}

export async function loadLinks (): Promise<void> {
  await loadTable()
}

/** The target, when the file at `key` with this `stat` is a link, one another part of the site may have just made. */
export async function targetOf (key: string, stat: FileStat): Promise<string | undefined> {
  return await linkTargetOf(key, stat)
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
