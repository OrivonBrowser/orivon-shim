// The kernel as one of the realms of a database's lock folder. Each holds a lock of its own name among all the site's programs
// while it lives, so that another kernel knows it has ended, and a Web Lock by which `node:sqlite` of its partition does.

import { HOLDER_LOCK, LAST_CALL_MS, holderLock, parsed, webLocks } from '../../../sqlite/realm-lock.js'
import { type LockManagerLike, lockName } from '../lock-holds.js'

/** What a kernel's name says of its lock manager: its lock is one a kernel can ask for, whichever partition it is in. */
const KERNEL = 'k'

const lockOf = (realm: string): string => lockName(`${HOLDER_LOCK}${realm}`)

export class KernelRealm {
  readonly name = `0-${[...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}-${KERNEL}`
  readonly #manager: () => LockManagerLike | undefined
  readonly #over: Promise<unknown>
  #ready: Promise<void> | undefined

  constructor (manager: () => LockManagerLike | undefined, over: Promise<unknown>) {
    this.#manager = manager
    this.#over = over
  }

  /** How long the last call of a kernel that has ended may still be on its way. */
  readonly lastCallsLeft = LAST_CALL_MS

  /** Settles once the kernel holds the lock of its name. */
  ready (): Promise<void> {
    return this.#ready ??= (async () => {
      const over = async (): Promise<unknown> => await this.#over
      void webLocks()?.request(holderLock(this.name), over).catch(() => {})
      await new Promise<void>((resolve, reject) => {
        const manager = this.#manager()
        if (manager === undefined) { resolve(); return }
        manager.request(lockOf(this.name), {}, async () => { resolve(); await over() }).catch(reject)
      })
    })()
  }

  /** Whether `realm` is a kernel that has ended. Of another realm the kernel knows by its mark's age alone. */
  async hasEnded (realm: string): Promise<boolean> {
    const manager = this.#manager()
    if (parsed(realm).manager !== KERNEL || realm === this.name || manager === undefined) return false
    return await manager.request(lockOf(realm), { ifAvailable: true }, async (lock) => lock !== null) as boolean
  }
}
