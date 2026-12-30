// The page's way to the locks of its child host's partition (../worker/far-locks.ts): one connection a page, made at the
// first lock a program in the page's own partition takes, over the bridge the page starts its children by. A browser whose
// host does not know them says so at once, and a page with no host has no program in another partition: the page's own Web
// Locks are then all there are.
//
// A lock that was given back is kept for KEPT_MS, held for nobody, and given to the next program of the page that asks.
// Only one can: it holds the page's own lock of the same name. The host asks for such a lock back when another wants it.

import { type FarAnswer, type FarLock, type FarLocks, type FromHostLocks, locksAtHome, type ToHostLocks } from '../worker/far-locks.js'
import type { FromWorker, ToWorker, WorkerLike } from '../worker/protocol.js'
import { createRemoteWorker, hasChildHost } from './host-client.js'

/** How long a host that could not be asked is not asked again. */
const AGAIN_MS = 30_000
/** After a host was lost, when the next one is asked again: the first answers may still come from the way to the dead one, or before the new one is up. */
const NEXT_MS = [10, 50, 200, 500, 1000, 2000] as const
const KEPT_MS = 100
/** How long after another wanted a lock it is not kept: asking a page for it costs more than two programs that take turns save. */
const SHARED_MS = 1000

type Lost = { readonly type: 'failed' | 'exit' }

class Asked {
  held = false
  /** Given with no host to hold it. */
  alone = false
  /** Held for nobody since then. */
  idleSince: number | undefined
  wanted = false
  closing = false
  answer!: (held: boolean) => void
  ended!: () => void
  readonly granted = new Promise<boolean>((resolve) => { this.answer = resolve })
  readonly over = new Promise<void>((resolve) => { this.ended = resolve })

  constructor (readonly name: string, readonly wait: boolean) {}
}

export class HostLocks implements FarLocks {
  readonly #connect: () => WorkerLike
  readonly #asked = new Map<number, Asked>()
  /** The number of the lock held under each name. */
  readonly #held = new Map<string, number>()
  /** The names others want too, and until when they are given back at once. */
  readonly #shared = new Map<string, number>()
  #worker: WorkerLike | undefined
  #ready = false
  /** A host has answered this page before: that one does not answer now says only that it is not up yet. */
  #known = false
  #tries = 0
  /** The next host is about to be asked for all that is held and waited for. */
  #waiting = false
  #lastId = 0
  #refusedAt = -Infinity
  #looking = false

  constructor (connect: () => WorkerLike) { this.#connect = connect }

  readonly isHome = async (): Promise<boolean> => false

  readonly yields = async (): Promise<boolean> => false

  readonly take = async (name: string, wait: boolean): Promise<FarAnswer> => {
    const kept = this.#held.get(name)
    const again = kept === undefined ? undefined : this.#asked.get(kept)
    if (kept !== undefined && again?.idleSince !== undefined && !again.closing) {
      again.idleSince = undefined
      return this.#lock(kept, again)
    }
    if (performance.now() - this.#refusedAt < AGAIN_MS) return 'home'
    const id = ++this.#lastId
    const asked = new Asked(name, wait)
    this.#asked.set(id, asked)
    if (!this.#waiting) {
      this.#connected()
      this.#send({ type: 'lock', id, name, wait })
    }
    if (wait) return this.#lock(id, asked)
    return await asked.granted ? this.#lock(id, asked) : 'busy'
  }

  /** What one program is given of it. */
  #lock (id: number, asked: Asked): FarLock {
    let settle!: () => void
    const closed = new Promise<void>((resolve) => { settle = resolve })
    let open = true
    return {
      id: `lock ${String(id)}`,
      held: asked.held,
      closed,
      granted: async () => await asked.granted,
      close: async () => {
        if (open) {
          open = false
          if (asked.held && !asked.wanted && !asked.alone && this.#asked.has(id) && !this.#isShared(asked.name)) this.#keep(asked)
          else await this.#giveBack(id, asked)
          settle()
        }
        await closed
      }
    }
  }

  #isShared (name: string): boolean {
    const until = this.#shared.get(name)
    if (until === undefined) return false
    if (performance.now() < until) return true
    this.#shared.delete(name)
    return false
  }

  #keep (asked: Asked): void {
    asked.idleSince = performance.now()
    this.#look()
  }

  /** Gives back, by and by, what nobody has asked for since. */
  #look (): void {
    if (this.#looking) return
    this.#looking = true
    const timer = setTimeout(() => {
      this.#looking = false
      const before = performance.now() - KEPT_MS
      let left = false
      for (const [id, asked] of this.#asked) {
        if (asked.idleSince === undefined || asked.closing) continue
        if (asked.idleSince <= before) void this.#giveBack(id, asked)
        else left = true
      }
      if (left) this.#look()
    }, KEPT_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }

  /** Before the page's thread is held, when it could not answer the host: no program of the page can lock a file meanwhile either. */
  letGoKept (): void {
    for (const [id, asked] of this.#asked) if (asked.idleSince !== undefined) void this.#giveBack(id, asked)
  }

  async #giveBack (id: number, asked: Asked): Promise<void> {
    if (asked.alone) this.#end(id)
    else if (!asked.closing && this.#asked.has(id)) {
      asked.closing = true
      this.#send({ type: 'unlock', id })
    }
    await asked.over
  }

  #send (message: ToHostLocks): void { this.#worker?.postMessage(message as unknown as ToWorker) }

  #connected (): void {
    if (this.#worker !== undefined) return
    const worker = this.#worker = this.#connect()
    this.#ready = false
    worker.onmessage = (event: MessageEvent<FromWorker>) => { if (this.#worker === worker) this.#hear(event.data as unknown as FromHostLocks | Lost) }
  }

  #hear (message: FromHostLocks | Lost): void {
    if (message.type === 'locks-ready') { this.#ready = this.#known = true; this.#tries = 0 }
    else if (message.type === 'locked') {
      const asked = this.#asked.get(message.id)
      if (asked === undefined) return
      if (message.held) this.#given(message.id, asked)
      else this.#end(message.id)
    } else if (message.type === 'unlocked') this.#end(message.id)
    else if (message.type === 'wanted') {
      const asked = this.#asked.get(message.id)
      if (asked === undefined) return
      this.#shared.set(asked.name, performance.now() + SHARED_MS)
      // One that is on its way back answers by that.
      if (asked.closing) return
      asked.wanted = true
      if (asked.idleSince !== undefined) void this.#giveBack(message.id, asked)
      else this.#send({ type: 'in-use', id: message.id })
    } else this.#lost()
  }

  #given (id: number, asked: Asked): void {
    asked.held = true
    asked.wanted = false
    this.#held.set(asked.name, id)
    asked.answer(true)
  }

  #end (id: number): void {
    const asked = this.#asked.get(id)
    if (asked === undefined) return
    this.#asked.delete(id)
    if (this.#held.get(asked.name) === id) this.#held.delete(asked.name)
    asked.answer(false)
    asked.ended()
  }

  /** The host is gone, and all that ran in it; or there is none to ask. What is held here is asked for again of the next one. */
  #lost (): void {
    const had = this.#ready
    this.#worker = undefined
    for (const [id, asked] of [...this.#asked]) if (asked.closing || asked.idleSince !== undefined) this.#end(id)
    if (!had && this.#known && this.#tries < NEXT_MS.length) {
      this.#waiting = true
      setTimeout(() => { this.#waiting = false; this.#again() }, NEXT_MS[this.#tries++])
      return
    }
    if (!had) {
      this.#tries = 0
      this.#refusedAt = performance.now()
      // Nothing runs in a host that is not there: whoever asks holds it.
      for (const [id, asked] of this.#asked) {
        asked.alone = true
        this.#given(id, asked)
      }
      return
    }
    this.#again()
  }

  #again (): void {
    // Given back while nobody was there to tell.
    for (const [id, asked] of [...this.#asked]) if (asked.closing) this.#end(id)
    if (this.#asked.size === 0) return
    this.#connected()
    for (const [id, asked] of this.#asked) this.#send({ type: 'lock', id, name: asked.name, wait: asked.held || asked.wait })
  }
}

const KEY = Symbol.for('orivon.shim.host-locks')
const realm = globalThis as unknown as Record<symbol, HostLocks | undefined>

const own = (): HostLocks => (realm[KEY] ??= new HostLocks(() => createRemoteWorker({ type: 'locks' })))

/**
 * This page's way to its child host's locks; a realm that starts no child in one is at home. Asked for nothing until a program locks a file. One
 * connection a realm, whatever copies of this module it runs.
 */
export const hostLocks: FarLocks = {
  isHome: async () => !hasChildHost(),
  take: async (name, wait) => hasChildHost() ? await own().take(name, wait) : 'home',
  // In the host itself a page may hold one.
  yields: async (name) => await locksAtHome.yields(name)
}

/** `HostLocks.letGoKept`, where the page has any. */
export function letGoKeptLocks (): void { realm[KEY]?.letGoKept() }
