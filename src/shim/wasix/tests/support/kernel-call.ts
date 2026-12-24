// A call as the kernel's own parts see it, over a real descriptor table and a memory of its own, with no program: what a
// test needs to drive one call, or one open file, and to order what happens around it.

import { GuestMemory } from '../../../wasi/memory.js'
import { waitFor } from '../../kernel/call.js'
import { Descriptors } from '../../kernel/descriptors.js'
import type { Call, Kernel } from '../../kernel/types.js'

export interface TestCall extends Call {
  readonly fds: Descriptors
  /** Room in the call's own memory, eight bytes aligned. */
  place: (length: number) => number
}

export function testKernel (): Kernel {
  return { options: {}, processes: new Map(), sendSignal: () => {} } as unknown as Kernel
}

export function testCall (kernel: Kernel = testKernel()): TestCall {
  const memory = new GuestMemory()
  memory.bind(new WebAssembly.Memory({ initial: 4 }))
  const thread = { ended: false, channel: { hasFlag: () => false }, waits: new Set<(reason: Error) => void>() }
  let next = 8
  return {
    kernel,
    memory,
    fds: new Descriptors(),
    process: { pid: 1, cwd: '/' },
    thread,
    place: (length: number) => {
      const at = next
      next += (length + 7) & ~7
      return at
    },
    wait: (sources: Iterable<never>, check: () => never, options?: object) => waitFor(thread, sources, check, options)
  } as unknown as TestCall
}

/** The errno a promise or a call fails with; 0 when it does not fail. */
export async function errnoOf (run: () => unknown): Promise<number> {
  try {
    await run()
    return 0
  } catch (error) {
    return (error as { errno: number }).errno
  }
}

/** Whether a promise has settled once everything already queued has run. */
export async function settled (promise: Promise<unknown>): Promise<boolean> {
  let done = false
  void promise.then(() => { done = true }, () => { done = true })
  await new Promise((resolve) => { setTimeout(resolve, 0) })
  return done
}

/** One of a call family's functions, whose arguments are typed by what the program passes. */
export function host (call: unknown): (...args: unknown[]) => unknown {
  return call as (...args: unknown[]) => unknown
}
