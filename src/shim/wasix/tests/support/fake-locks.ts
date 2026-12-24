// The part of the Web Locks API a kernel uses, exclusive locks only, for tests that must see who holds what.

import type { KernelOptions } from '../../kernel/types.js'

type Manager = NonNullable<KernelOptions['locks']>

export interface FakeLocks {
  readonly manager: Manager
  /** The names held now. */
  held (): string[]
  /** The requests that wait their turn. */
  queued (): number
}

export function fakeLocks (): FakeLocks {
  const holders = new Set<string>()
  const queues = new Map<string, Array<() => void>>()

  const next = (name: string): void => {
    holders.delete(name)
    queues.get(name)?.shift()?.()
  }

  const request = async (name: string, options: LockOptions, run: (lock: Lock | null) => unknown): Promise<unknown> => {
    await Promise.resolve()
    if (holders.has(name)) {
      if (options.ifAvailable === true) return await run(null)
      await new Promise<void>((resolve, reject) => {
        const queue = queues.get(name) ?? []
        queues.set(name, queue)
        const turn = (): void => { holders.add(name); resolve() }
        queue.push(turn)
        options.signal?.addEventListener('abort', () => {
          const at = queue.indexOf(turn)
          if (at >= 0) queue.splice(at, 1)
          reject(new DOMException('aborted', 'AbortError'))
        })
      })
    }
    holders.add(name)
    try {
      return await run({ name, mode: 'exclusive' })
    } finally {
      next(name)
    }
  }

  return {
    manager: { request } as unknown as Manager,
    held: () => [...holders],
    queued: () => [...queues.values()].reduce((sum, queue) => sum + queue.length, 0)
  }
}
