// The single instance lock of Electron. One tab of a site is one instance, held with a Web Lock of the origin: the tab
// that holds it hears every later one over a `BroadcastChannel`, as Electron's first process hears the second. `load()`
// asks for it before main runs, so `requestSingleInstanceLock` can answer at once, as Electron's does.

import type { RealmGlobal } from './seams.js'

const NAME = 'orivon-electron-instance'
/** How long a tab is retried for: a reload meets the lock of the document it replaces for a moment. */
const RETRY_FOR_MS = 300
const RETRY_EVERY_MS = 50

/** What a second tab tells the holder. */
export interface SecondInstance { readonly argv: string[], readonly cwd: string, readonly additionalData: unknown }

export interface InstanceLock {
  /** Asks for the lock, once; resolves when the answer is known, with `false` where a release came first. */
  acquire (): Promise<boolean>
  /** `true` when this tab is the one instance. */
  held (): boolean
  /** `true` when another tab is known to hold it. */
  taken (): boolean
  /** Tells the holder that this tab asked and was refused. */
  announce (second: SecondInstance): void
  /** Asks the holder to quit, for the button that takes the app over. */
  takeOver (): void
  release (): void
  /** The holder hears `second` for each later tab, and `quit` when one asks to take over. */
  listen (second: (info: SecondInstance) => void, quit: () => void): void
}

interface Locks { request (name: string, options: { ifAvailable: true }, held: (lock: unknown) => unknown): Promise<unknown> }
interface Channel { postMessage (data: unknown): void, onmessage: ((event: { data: unknown }) => void) | null, close (): void }

export function createInstanceLock (global: RealmGlobal): InstanceLock {
  const realm = global as unknown as { navigator?: { locks?: Locks | null }, BroadcastChannel?: new (name: string) => Channel, addEventListener?: (type: 'pagehide', listener: () => void) => void }
  let holds = false
  let other = false
  let release: (() => void) | undefined
  let asked: Promise<boolean> | undefined
  /** Goes up with every release, which ends the asking under way: two at once would refuse each other the lock. */
  let releases = 0
  let channel: Channel | undefined
  let heard: ((info: SecondInstance) => void) | undefined
  let quit: (() => void) | undefined

  const open = (): Channel | undefined => {
    if (channel === undefined && realm.BroadcastChannel !== undefined) {
      channel = new realm.BroadcastChannel(NAME)
      channel.onmessage = ({ data }) => {
        const message = data as { second?: SecondInstance, quit?: boolean, holding?: boolean }
        if (message.holding !== undefined) other = message.holding
        if (!holds) return
        if (message.second !== undefined) heard?.(message.second)
        if (message.quit === true) quit?.()
      }
    }
    return channel
  }

  const tryOnce = async (locks: Locks): Promise<boolean> => await new Promise<boolean>((answer) => {
    locks.request(NAME, { ifAvailable: true }, async (lock) => {
      answer(lock !== null)
      if (lock === null) return
      await new Promise<void>((resolve) => { release = resolve })
    }).catch(() => { answer(true) })
  })

  /** What a tab that no longer holds it has to hear to answer a later request at once. */
  const tell = (holding: boolean): void => {
    try {
      open()?.postMessage({ holding })
    } catch {
      // A channel that is gone tells nobody.
    }
  }
  realm.addEventListener?.('pagehide', () => { if (holds) tell(false) })

  return {
    acquire: async () => {
      asked ??= (async () => {
        const locks = realm.navigator?.locks
        // A realm with no locks (a worker of an old engine) has no other tab to tell apart from.
        if (locks === undefined || locks === null) { holds = true; return true }
        const until = Date.now() + RETRY_FOR_MS
        const mine = releases
        for (;;) {
          const got = await tryOnce(locks)
          if (mine !== releases) {
            if (got) release?.()
            return false
          }
          holds = got
          other = !holds
          if (holds) tell(true)
          if (holds || Date.now() >= until) return true
          await new Promise((resolve) => { setTimeout(resolve, RETRY_EVERY_MS) })
          if (mine !== releases) return false
        }
      })()
      return await asked
    },
    held: () => holds,
    taken: () => other,
    announce: (second) => { open()?.postMessage({ second }) },
    takeOver: () => { open()?.postMessage({ quit: true }) },
    release: () => {
      if (holds) tell(false)
      else open()
      holds = false
      releases += 1
      release?.()
      release = undefined
      asked = undefined
    },
    listen: (second, stop) => {
      heard = second
      quit = stop
      open()
    }
  }
}
