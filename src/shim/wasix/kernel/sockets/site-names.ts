// Unix sockets beyond one family of processes. The app's parts have one table of the servers they listen with on a path or
// an abstract name (net/local/bus.ts): the page's `net`, its threads, its forked children and the site's other tabs. A
// listener of this kernel is in it too, and a connect that finds none in its own family asks there, so a program and the
// app's Node code meet at a path as two processes of one computer do.

import { register, connectTo, type LocalConnection } from '../../../net/local/bus.js'
import { VIRTUAL_ROOT } from '../../../virtual-root.js'
import type { Call } from '../types.js'
import { vfsFor } from '../vfs/index.js'
import type { UnixName } from './sockaddr.js'

/**
 * What the app's other parts know `name` by, none for a name only the family can reach. The site's files are both `/` and
 * the virtual root here, and only the virtual root for the app's Node code, which has any other path as it was written.
 */
export async function siteKeys (call: Call, name: UnixName, followLast: boolean): Promise<readonly string[]> {
  if (name.kind === 'abstract') return [`\0${name.name}`]
  if (name.kind === 'unnamed') return []
  return await vfsFor(call.kernel).at(call.process.cwd, name.path, followLast, async ({ place, path }) => {
    if (place.kind !== 'files') return []
    const inApp = `${VIRTUAL_ROOT}/${place.key}`
    return path === inApp ? [inApp] : [inApp, path]
  }, call)
}

type Take = (socket: LocalConnection) => void

/** The keys this realm's kernels serve. A path unlinked under a listener is free for the next one, which takes over its key. */
const serving = new Map<string, { take: Take, readonly close: () => void }>()

async function serveKey (key: string, take: Take): Promise<(() => void) | undefined> {
  let held = serving.get(key)
  if (held === undefined) {
    const registration = await register(key)
    if (registration === null) return undefined
    const made = { take, close: () => { registration.close().catch(() => {}) } }
    serving.set(key, held = made)
    void (async () => {
      const reader = registration.connections.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        made.take(value as LocalConnection)
      }
    })()
  }
  const mine = held
  mine.take = take
  return () => {
    if (mine.take !== take || serving.get(key) !== mine) return
    serving.delete(key)
    mine.close()
  }
}

/** Serves every one of `keys`, or none: undefined where another part of the app has one. */
export async function serveSite (keys: readonly string[], take: Take): Promise<(() => void) | undefined> {
  const stops: Array<() => void> = []
  const stop = (): void => { for (const one of stops.splice(0)) one() }
  for (const key of keys) {
    const served = await serveKey(key, take)
    if (served === undefined) { stop(); return undefined }
    stops.push(served)
  }
  return stop
}

/** A connection to the server another part of the app has under one of `keys`. */
export async function reachSite (keys: readonly string[]): Promise<LocalConnection | undefined> {
  for (const key of keys) {
    const socket = await connectTo(key, new AbortController().signal)
    if (socket !== null) return socket
  }
  return undefined
}
