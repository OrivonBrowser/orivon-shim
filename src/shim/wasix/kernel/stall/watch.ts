// Watches a family of programs for a stall, where `ORIVON_WASIX_STALL=<seconds>` is in the first program's environment:
// after that long with no call asked or answered, what every thread is in and waits for is told to the console, or to
// who asked for it, once for each such stretch. `report` writes the same on demand. Off, it costs nothing.

import type { PendingCall } from '../../channel.js'
import type { Kernel } from '../types.js'
import type { KernelThread } from '../process.js'
import { stallReport } from './report.js'

/** What a thread asked last. */
export interface Asked {
  readonly call: PendingCall
  readonly at: number
  readonly bell: number
  answered: boolean
}

export class StallWatch {
  #moves = 0
  #seen = -1
  #still = 0
  #told = false
  readonly #timer: ReturnType<typeof setInterval>

  constructor (private readonly kernel: Kernel, seconds: number, tell: (report: string) => void) {
    const every = Math.min(1000, seconds * 500)
    this.#timer = setInterval(() => {
      if (this.#moves !== this.#seen) { this.#seen = this.#moves; this.#still = 0; this.#told = false; return }
      this.#still += every
      if (this.#told || this.#still < seconds * 1000) return
      this.#told = true
      tell(`orivon WASIX host: nothing has moved for ${seconds} s\n${this.report()}`)
    }, every)
  }

  asked (thread: KernelThread, call: PendingCall): void {
    this.#moves++
    thread.asked = { call, at: performance.now(), bell: thread.channel.bell, answered: false }
  }

  answered (thread: KernelThread): void {
    this.#moves++
    if (thread.asked !== undefined) thread.asked.answered = true
  }

  report (): string {
    return stallReport(this.kernel)
  }

  stop (): void {
    clearInterval(this.#timer)
  }
}

/** The watch a program's environment asks for, or none. */
export function stallWatch (kernel: Kernel, env: readonly string[], tell: (report: string) => void = (report) => { console.warn(report) }): StallWatch | undefined {
  const found = env.find((entry) => entry.startsWith('ORIVON_WASIX_STALL='))
  const seconds = Number(found?.slice(found.indexOf('=') + 1) ?? NaN)
  return seconds > 0 ? new StallWatch(kernel, seconds, tell) : undefined
}
