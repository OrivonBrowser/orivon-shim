// Windows ends a wait at the next step of its clock, one each 15.6 ms, unless something in the process has a timer that is due
// within two of them: then a step is 1 ms. A thread waits on a futex by itself, with the engine's own wait, which asks for no
// such thing: a wait for 1 ms took 16, one for 17 took 31. So the kernel holds a timer of its own for as long as threads make waits
// that short, from the first that ended late.

/** Under 32 ms, or the browser takes the timer for one that needs no fine clock. */
const TIMER_MS = 25
/** The timers without another such wait until it is let go: a finer clock takes power. */
const REST = 40

export class FineClock {
  readonly #waits: () => number
  #timer: ReturnType<typeof setTimeout> | undefined
  #seen = 0
  #still = 0

  /** `waits` changes with each short wait of the family's threads. */
  constructor (waits: () => number) { this.#waits = waits }

  /** A short wait ended late. */
  hold (): void {
    this.#still = 0
    if (this.#timer === undefined) this.#arm()
  }

  #arm (): void {
    this.#timer = setTimeout(() => {
      const waits = this.#waits()
      this.#still = waits === this.#seen ? this.#still + 1 : 0
      this.#seen = waits
      if (this.#still < REST) this.#arm()
      else this.#timer = undefined
    }, TIMER_MS)
    // Node keeps a process for a timer, and this one is not the program's.
    ;(this.#timer as { unref?: () => void }).unref?.()
  }

  close (): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
  }
}
