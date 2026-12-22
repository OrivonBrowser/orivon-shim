// A guest path resolved through the symbolic links the shim keeps for the app (../fs/links.ts), so a WASI program and a
// Node program of one site see the same links. A directory descriptor stays a capability for what is under it: a link that
// leads out of it is NOTCAPABLE, like a `..` that climbs out.

import { join } from 'path/posix'
import type { FileStat } from '../../contracts/handles.js'
import {
  flushTable, flushTableSync, keyOf, linkAt, linkTargetOf, linkTargetOfSync, loadTable, loadTableSync
} from '../fs/links.js'
import { hasNamedLinkFs } from '../fs/link-store.js'
import { getOrivon } from '../orivon-global.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import type { HostContext } from './context.js'
import { type Op, shimCall } from './effects.js'
import { Errno } from './errno.js'
import { isShimFolder } from './root-marks.js'
import { type DirectoryEntry, PathError, type ResolvedPath, resolveGuestPath } from './fds.js'

/** Linux's bound on the links one path may pass through. */
const MAX_FOLLOWED = 40

/** The link store needs the app's orivon; a host with no such thing (a unit test) has no links. */
export function hasLinkStore (): boolean {
  if (hasNamedLinkFs()) return true
  try {
    getOrivon()
    return true
  } catch {
    return false
  }
}

export function * loadLinks (): Op<void> {
  if (hasLinkStore()) yield * shimCall(loadTable, loadTableSync)
}

export function * flushLinks (api: string): Op<void> {
  yield * shimCall(flushTable, () => { flushTableSync(api) })
}

/** The target of the link at `path`, whose own file is `stat`; undefined when it is not one. */
export function * linkOf (path: string, stat: FileStat): Op<string | undefined> {
  if (!hasLinkStore()) return undefined
  const key = keyOf(path)
  return yield * shimCall(async () => await linkTargetOf(key, stat), () => linkTargetOfSync(key, stat))
}

function partsOf (text: string): string[] {
  return text.split('/').filter((part) => part !== '' && part !== '.')
}

/**
 * Where an absolute link target leads: a Node program writes the app's virtual root in full, a WASI program names its own
 * directories, so the longest preopen name that starts the target wins.
 */
function absoluteParts (ctx: HostContext, target: string): string[] {
  if (target === VIRTUAL_ROOT || target.startsWith(`${VIRTUAL_ROOT}/`)) return partsOf(target.slice(VIRTUAL_ROOT.length))
  const preopens = [...ctx.fds.values()].filter((e): e is DirectoryEntry => e.kind === 'directory' && e.preopenName !== undefined)
  if (preopens.length === 0) return partsOf(target)
  const named = preopens
    .map((entry) => ({ path: entry.path === '.' ? '' : entry.path, name: (entry.preopenName as string).replace(/(.)\/+$/, '$1') }))
    .filter(({ name }) => target === name || target.startsWith(name === '/' ? '/' : `${name}/`))
    .sort((a, b) => b.name.length - a.name.length)[0]
  if (named === undefined) throw new PathError(Errno.NOTCAPABLE)
  return [...partsOf(named.path), ...partsOf(target.slice(named.name.length))]
}

/** The path the links of `base`/`guestPath` lead to, or undefined when no link was met. */
function follow (ctx: HostContext, base: string, guestPath: string, followLast: boolean): string | undefined {
  const root = partsOf(base)
  const done = [...root]
  const queue = partsOf(guestPath)
  let followed = 0
  while (queue.length > 0) {
    const part = queue.shift() as string
    if (part === '..') {
      if (done.length === 0) throw new PathError(Errno.NOTCAPABLE)
      done.pop()
      continue
    }
    done.push(part)
    if (queue.length === 0 && !followLast) break
    const target = linkAt(done.join('/'))
    if (target === undefined) continue
    if ((followed += 1) > MAX_FOLLOWED) throw new PathError(Errno.LOOP)
    done.pop()
    if (target.startsWith('/')) {
      done.length = 0
      queue.unshift(...absoluteParts(ctx, target))
    } else {
      queue.unshift(...partsOf(target))
    }
  }
  if (followed === 0) return undefined
  if (root.some((part, i) => done[i] !== part)) throw new PathError(Errno.NOTCAPABLE)
  return done.length === 0 ? '.' : join(...done)
}

/**
 * `guestPath` under the directory `base`, as confined paths name it. `followLast` says whether a link at the very end is
 * followed; a trailing slash follows it whatever the caller says.
 */
export function * resolveAt (
  ctx: HostContext, base: Pick<DirectoryEntry, 'path'>, guestPath: string, followLast: boolean
): Op<ResolvedPath> {
  const lexical = resolveGuestPath(base, guestPath)
  yield * loadLinks()
  const deep = followLast || lexical.trailingSlash
  const path = follow(ctx, base.path, guestPath, deep) ?? lexical.path
  if (isShimFolder(path)) throw new PathError(Errno.NOENT)
  return {
    path,
    trailingSlash: lexical.trailingSlash,
    ...deep ? { again: () => resolveAt(ctx, base, guestPath, true) } : { nofollow: true }
  }
}
