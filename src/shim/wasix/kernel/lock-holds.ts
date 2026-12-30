// A file's locks as other kernels of the same site see them. Programs that share no kernel (two Workers, two tabs) share
// the Web Locks of their origin, so a kernel holds one, exclusive, under the file's real path for as long as any lock of
// its own is on the file. Locks the browser cannot hold are refused rather than given. A Web Lock ends at a session partition: what a
// kernel is given for the origin's locks reaches the child host's too (../../worker/far-locks.ts; ../README.md, "File locks").

export type LockManagerLike = Pick<LockManager, 'request'>

export function lockName (key: string): string {
  return `orivon.wasix.lock:${key}`
}

interface Asking {
  readonly granted: Promise<boolean>
  /** Takes back a request that waits its turn. */
  readonly abort: AbortController
  readonly onlyIfFree: boolean
}

export class WebHold {
  #release: (() => void) | undefined
  #asking: Asking | undefined
  /** Settles once a lock being given back is gone: a request made sooner would find it still held. */
  #letting: Promise<unknown>
  /** Set when the browser refused a request, rather than making it wait. */
  failed = false

  /** `after` is the `released` of the hold before this one under the same name, whose lock may not be gone yet. */
  constructor (readonly manager: LockManagerLike, readonly name: string, readonly changed: () => void, after: Promise<unknown> = Promise.resolve()) {
    this.#letting = after
  }

  /** Settles once no lock that was given back is still held. */
  get released (): Promise<unknown> { return this.#letting }

  get held (): boolean { return this.#release !== undefined }

  /** True once this kernel holds the lock; false where another does. Takes it only if it is free now. */
  async takeIfFree (): Promise<boolean> {
    if (this.held) return true
    // A request that waits means another kernel holds it.
    if (this.#asking !== undefined && !this.#asking.onlyIfFree) return false
    return await this.#ask(true).granted
  }

  /** Asks for the lock and waits for a turn; `changed` is called when it comes. */
  want (): void {
    if (!this.held && this.#asking === undefined) this.#ask(false)
  }

  #ask (onlyIfFree: boolean): Asking {
    if (this.#asking !== undefined) return this.#asking
    const abort = new AbortController()
    let answer!: (granted: boolean) => void
    const granted = new Promise<boolean>((resolve) => { answer = resolve })
    const asking: Asking = { granted, abort, onlyIfFree }
    this.#asking = asking
    const done = (held: boolean): void => {
      if (this.#asking === asking) this.#asking = undefined
      answer(held)
    }
    const request = this.#letting.then(async () => {
      if (abort.signal.aborted) return
      // The browser takes no signal with `ifAvailable`.
      const options: LockOptions = onlyIfFree ? { ifAvailable: true } : { signal: abort.signal }
      await this.manager.request(this.name, options, async (lock) => {
        if (lock === null || abort.signal.aborted) return
        await new Promise<void>((release) => {
          this.#release = release
          done(true)
          this.changed()
        })
      })
    })
    void request.then(() => {
      done(false)
      // Who waits for a turn asks for one now.
      if (onlyIfFree && !this.held) this.changed()
    }, (error: unknown) => {
      if (!abort.signal.aborted) {
        this.failed = true
        console.error(`orivon WASIX host: the browser refused the lock ${this.name}`, error)
      }
      done(false)
      this.changed()
    })
    this.#current = request
    return asking
  }

  /** The last request made, which settles once its lock is let go. */
  #current: Promise<unknown> = Promise.resolve()

  /** Gives the lock back, or stops asking for it. */
  letGo (): void {
    if (this.#release === undefined && this.#asking === undefined) return
    this.#asking?.abort.abort()
    this.#asking = undefined
    this.#release?.()
    this.#release = undefined
    this.#letting = this.#current.catch(() => {})
  }
}
