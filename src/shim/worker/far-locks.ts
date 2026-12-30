// The locks of a site's files across the browser's session partitions. The site's child host runs what the page spawns in a
// partition of its own, and a Web Lock ends at the partition, while the files are the same. The host's partition is the one
// all kernels meet in: a kernel there holds its Web Locks and nothing more, one in the page's partition holds the page's
// first and then the host's (`locksOfBoth`), which it asks for through whoever serves its orivon.* (orivon-server.ts), up to
// the page, which asks the host (../child-process/host-locks.ts; the host's end is `serveHostLocks`).
//
// The page keeps a lock of the host's for a moment after its program gave it back, so that a program that locks a file a
// thousand times a second asks the host once. Whoever meets such a lock in the host asks the page to yield it, and is told
// that it is free or that a program does hold it.

import { FAR_LOCKS } from './symbols.js'

/** A lock of the host's partition, held or waited for until it is closed. It is a handle, so it goes with the Worker that asked. */
export interface FarLock {
  readonly id: string
  readonly held: boolean
  readonly closed: Promise<void>
  /** Settles once the lock is held; false where it never will be. */
  granted: () => Promise<boolean>
  /** Settles once another may have it. */
  close: () => Promise<void>
}

/** `'home'`: the asker's own Web Locks are all there are, in the host or where a page has none. `'busy'`: another holds it, and `wait` was not set. */
export type FarAnswer = FarLock | 'home' | 'busy'

export interface FarLocks {
  /** Whether the asker is in the host's partition. */
  readonly isHome: () => Promise<boolean>
  readonly take: (name: string, wait: boolean) => Promise<FarAnswer>
  /** Asked in the host's partition of a lock another has: true once a page that held it for nobody has given it back. */
  readonly yields: (name: string) => Promise<boolean>
}

/** The names a kernel may ask for: no other lock of the host's partition is reached this way. */
export const FILE_LOCK_PREFIX = 'orivon.wasix.lock:'

export type ToHostLocks =
  | { readonly type: 'lock', readonly id: number, readonly name: string, readonly wait: boolean }
  | { readonly type: 'unlock', readonly id: number }
  /** The answer to `wanted`, where a program holds it. */
  | { readonly type: 'in-use', readonly id: number }
export type FromHostLocks =
  | { readonly type: 'locks-ready' }
  | { readonly type: 'locked', readonly id: number, readonly held: boolean }
  | { readonly type: 'unlocked', readonly id: number }
  /** Another asks for it. */
  | { readonly type: 'wanted', readonly id: number }

type Manager = Pick<LockManager, 'request'>

/** What a server of orivon.* answers for the member `locks`: `own` is the page's way to its host, where it has one. */
export async function serveFarLocks (orivon: object, member: string, [name, wait]: readonly unknown[], own?: FarLocks): Promise<FarAnswer | boolean> {
  const further = (orivon as { [FAR_LOCKS]?: FarLocks })[FAR_LOCKS] ?? own ?? locksAtHome
  if (member === 'isHome') return await further.isHome()
  if ((member !== 'take' && member !== 'yields') || typeof name !== 'string' || !name.startsWith(FILE_LOCK_PREFIX)) throw new TypeError('orivon has no such lock')
  if (member === 'yields') return await further.yields(name)
  return await further.take(name, wait === true)
}

/** How long a page is waited for that does not say whether a program of its own holds a lock: its thread is held. */
const ANSWER_MS = 5000
/** How often a lock that was yielded, and that somebody else was faster to take, is tried again. */
const TRIES = 3

/** What a page holds of the host's locks, by name, in the host. */
const ofPages = new Map<string, () => Promise<boolean>>()

/** The host's own answers to the programs that run there. */
export const locksAtHome: FarLocks = {
  isHome: async () => true,
  take: async () => 'home',
  yields: async (name) => await ofPages.get(name)?.() ?? false
}

/** `manager` in the host's partition, where a page may hold a lock for no program. `yields` asks it for the lock. */
function yielding (manager: Manager, yields: FarLocks['yields']): Manager {
  const request = async (name: string, options: LockOptions, callback: (lock: Lock | null) => unknown): Promise<unknown> => {
    for (let tries = 1; ; tries++) {
      let had = false
      const answer = await manager.request(name, { ifAvailable: true }, async (lock) => {
        if (lock === null) return undefined
        had = true
        return await callback(lock)
      })
      if (had) return answer
      if (options.ifAvailable !== true) break
      if (tries === TRIES || !await yields(name)) return await callback(null)
    }
    // In the queue before the page is asked.
    const turn = manager.request(name, options, callback as LockGrantedCallback<unknown>)
    void yields(name).catch(() => {})
    return await turn
  }
  return { request: request as LockManager['request'] }
}

interface Given { readonly name: string, readonly abort: AbortController, release?: () => void, wanted?: { readonly promise: Promise<boolean>, readonly answer: (free: boolean) => void } }

/** The host's end, for one page: every lock goes when the page does. */
export function serveHostLocks (port: MessagePort, manager: Manager): void {
  const locks = yielding(manager, locksAtHome.yields)
  const asked = new Map<number, Given>()
  const post = (message: FromHostLocks): void => { try { port.postMessage(message) } catch { /* the page is gone */ } }
  const drop = (id: number): void => {
    const lock = asked.get(id)
    lock?.abort.abort()
    lock?.release?.()
  }
  const wanted = (id: number, lock: Given): () => Promise<boolean> => async () => {
    if (lock.wanted === undefined) {
      let answer!: (free: boolean) => void
      const promise = new Promise<boolean>((resolve) => { answer = resolve })
      const late = setTimeout(() => { answer(false) }, ANSWER_MS)
      lock.wanted = { promise, answer: (free) => { clearTimeout(late); delete lock.wanted; answer(free) } }
      post({ type: 'wanted', id })
    }
    return await lock.wanted.promise
  }
  const take = async ({ id, name, wait }: ToHostLocks & { type: 'lock' }): Promise<void> => {
    const lock: Given = { name, abort: new AbortController() }
    asked.set(id, lock)
    let held = false
    try {
      await locks.request(name, wait ? { signal: lock.abort.signal } : { ifAvailable: true }, async (given) => {
        if (given === null || lock.abort.signal.aborted) return
        held = true
        const yields = wanted(id, lock)
        ofPages.set(name, yields)
        await new Promise<void>((resolve) => {
          lock.release = resolve
          post({ type: 'locked', id, held: true })
        })
        if (ofPages.get(name) === yields) ofPages.delete(name)
      })
    } catch { /* taken back while it waited, or refused: it is not held */ }
    asked.delete(id)
    lock.wanted?.answer(true)
    post(held ? { type: 'unlocked', id } : { type: 'locked', id, held: false })
  }
  const end = (): void => { for (const id of [...asked.keys()]) drop(id) }
  port.onmessage = (event: MessageEvent<ToHostLocks | { readonly type: 'terminate' }>) => {
    const message = event.data
    if (message.type === 'lock' && message.name.startsWith(FILE_LOCK_PREFIX)) void take(message)
    else if (message.type === 'unlock') drop(message.id)
    else if (message.type === 'in-use') asked.get(message.id)?.wanted?.answer(false)
    else if (message.type === 'terminate') end()
  }
  port.addEventListener('close', end)
  port.start()
  post({ type: 'locks-ready' })
}

/**
 * The Web Locks a kernel holds its files under: its own partition's, `near`, and below each the host's. In the
 * host's partition there is one. Always in this order, so that no two wait for each other.
 */
export function locksOfBoth (near: Manager | undefined, far: FarLocks | undefined): Manager | undefined {
  if (near === undefined || near === null || far === undefined) return near ?? undefined
  // Asked at the first lock: a program that takes none asks nothing.
  let where: Promise<Manager | undefined> | undefined
  const request = async (name: string, options: LockOptions, callback: (lock: Lock | null) => unknown): Promise<unknown> => {
    const home = await (where ??= far.isHome().then((is) => is ? yielding(near, far.yields) : undefined, () => near))
    if (home !== undefined) return await home.request(name, options, callback as LockGrantedCallback<unknown>)
    return await near.request(name, options, async (lock) => {
      if (lock === null) return await callback(null)
      const below = await under(name, options)
      if (below === 'busy') return await callback(null)
      try {
        return await callback(lock)
      } finally {
        if (below !== 'home') await below.close().catch(() => {})
      }
    })
  }

  /** The host's lock, once it is held. One attempt first: what is free is had in one call. */
  const under = async (name: string, { ifAvailable, signal }: LockOptions): Promise<FarAnswer> => {
    let answer = await far.take(name, false)
    if (answer !== 'busy' || ifAvailable === true) return answer
    answer = await far.take(name, true)
    if (typeof answer === 'string') return answer
    const lock = answer
    const stop = (): void => { void lock.close().catch(() => {}) }
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted === true) stop()
    const held = await lock.granted().catch(() => false)
    signal?.removeEventListener('abort', stop)
    if (held && signal?.aborted !== true) return lock
    if (held) stop()
    return 'busy'
  }
  return { request: request as LockManager['request'] }
}
