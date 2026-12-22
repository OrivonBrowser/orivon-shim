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
  /** Asks for the lock, once; resolves when the answer is known. */
  acquire (): Promise<void>
  /** `true` when this tab is the one instance. */
  held (): boolean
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
  const realm = global as unknown as { navigator?: { locks?: Locks | null }, BroadcastChannel?: new (name: string) => Channel, setTimeout?: typeof setTimeout }
  let holds = false
  let release: (() => void) | undefined
  let asked: Promise<void> | undefined
  let channel: Channel | undefined
  let heard: ((info: SecondInstance) => void) | undefined
  let quit: (() => void) | undefined

  const open = (): Channel | undefined => {
    if (channel === undefined && realm.BroadcastChannel !== undefined) {
      channel = new realm.BroadcastChannel(NAME)
      channel.onmessage = ({ data }) => {
        if (!holds) return
        const message = data as { second?: SecondInstance, quit?: boolean }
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

  return {
    acquire: async () => {
      asked ??= (async () => {
        const locks = realm.navigator?.locks
        // A realm with no locks (a worker of an old engine) has no other tab to tell apart from.
        if (locks === undefined || locks === null) { holds = true; return }
        const until = Date.now() + RETRY_FOR_MS
        for (;;) {
          holds = await tryOnce(locks)
          if (holds || Date.now() >= until) return
          await new Promise((resolve) => { setTimeout(resolve, RETRY_EVERY_MS) })
        }
      })()
      await asked
    },
    held: () => holds,
    announce: (second) => { open()?.postMessage({ second }) },
    takeOver: () => { open()?.postMessage({ quit: true }) },
    release: () => {
      holds = false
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
