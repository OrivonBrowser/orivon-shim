// The two opens that a symbolic link the shim keeps refuses, as Node's do: an exclusive create (`x`) of a name that is a link,
// dangling ones included, is EEXIST, and `O_NOFOLLOW` of one is ELOOP. orivon.fs sees only the empty file the link is kept in.

import type { OpenRequest } from './flags.js'
import { storeFs } from './link-store.js'
import { hasLinks, linkTargetOf, linkTargetOfSync, tableVersion } from './links.js'
import { confine, confineSync, fsError, guarded, pathText, type PathLike } from './paths.js'
import { keyOf } from './store-keys.js'
import { guardedSync, syncFs } from './sync-orivon.js'
import { pickedTarget } from './picked.js'

const exclusive = (flags: string): boolean => flags.includes('x')

const asks = (request: Pick<OpenRequest, 'flags' | 'noFollow'>): boolean => request.noFollow === true || exclusive(request.flags)

function refusal (flags: string, path: PathLike): Error {
  return exclusive(flags)
    ? fsError('EEXIST', 'file already exists', 'open', pathText(path))
    : fsError('ELOOP', 'too many symbolic links encountered', 'open', pathText(path))
}

export async function refuseLink (path: PathLike, request: Pick<OpenRequest, 'flags' | 'noFollow'>): Promise<void> {
  if (!asks(request) || pickedTarget(path, 'open') !== undefined) return
  if (await isKeptLink(path, 'open')) throw refusal(request.flags, path)
}

/** Whether the name itself is a link the shim keeps. Asks nothing where the site has none; nothing at the name is no link. */
export async function isKeptLink (path: PathLike, syscall: string): Promise<boolean> {
  const at = await confine(path, syscall, false)
  if (!hasLinks()) return false
  const since = tableVersion()
  const stat = await guarded(async () => await storeFs().stat(at), { syscall, path }).catch(() => undefined)
  return stat !== undefined && await linkTargetOf(keyOf(at), stat, false, since) !== undefined
}

export function refuseLinkSync (path: PathLike, request: Pick<OpenRequest, 'flags' | 'noFollow'>): void {
  if (!asks(request) || pickedTarget(path, 'open') !== undefined) return
  if (isKeptLinkSync(path, 'open', 'fs.openSync')) throw refusal(request.flags, path)
}

/** isKeptLink's synchronous twin. */
export function isKeptLinkSync (path: PathLike, syscall: string, api: string): boolean {
  const at = confineSync(path, syscall, api, false)
  if (!hasLinks()) return false
  let stat
  try {
    stat = guardedSync(() => syncFs(api).stat(at), { syscall, path })
  } catch {
    return false
  }
  return linkTargetOfSync(keyOf(at), stat) !== undefined
}
