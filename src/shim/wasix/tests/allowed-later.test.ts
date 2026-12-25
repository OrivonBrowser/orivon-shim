// A kernel made before the page has read the site's `resources` grant (a program started early) holds its family to what
// `allow` gives it, as a kernel told at its start does.

import { describe, expect, it, vi } from 'vitest'
import { PAGE } from '../arena/layout.js'
import { createKernel } from '../kernel/kernel.js'
import type { Resources } from '../kernel/limits.js'
import { arenaFor } from '../kernel/shared/arena.js'
import { sysctlTree } from '../kernel/vfs/made/proc/sysctl.js'
import type { Kernel, KernelOptions } from '../kernel/types.js'

const SITE: Resources = { programs: 32, threads: 40, sharedMemoryBytes: 1 << 26, declarable: true }

const kernelOf = (more: Partial<KernelOptions> = {}): ReturnType<typeof createKernel> => createKernel({
  wasm: WebAssembly, pid: 2, createWorker: () => ({ postMessage () {}, terminate () {}, onmessage: null, onerror: null }), ...more
} as unknown as KernelOptions)

/** What a program reads in a file of `/proc/sys/kernel`. */
function setting (kernel: Kernel, name: string): string {
  const folder = (node: unknown, child: string): unknown => (node as { child: (name: string) => unknown }).child(child)
  const file = folder(folder(sysctlTree(), 'kernel'), name) as { read: (asker: { kernel: Kernel }) => unknown }
  return String(file.read({ kernel }))
}

/** Twice what the site declares. */
const tooMuch = (kernel: Kernel): void => { arenaFor(kernel).charge((1 << 27) / PAGE) }

describe('a kernel allowed after it was made', () => {
  const heldTo = (kernel: Kernel): void => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => { tooMuch(kernel) }).toThrow()
    for (const name of ['threads-max', 'shmmax', 'shmall']) expect([name, setting(kernel, name)]).toEqual([name, setting(kernelOf({ resources: SITE }), name)])
    vi.restoreAllMocks()
  }

  it('refuses shared memory and answers /proc/sys as one told at its start', () => {
    heldTo(kernelOf({ resources: SITE }))
    const late = kernelOf()
    late.allow(SITE)
    heldTo(late)
  })

  it('does so where the program had taken shared memory before', () => {
    const late = kernelOf()
    arenaFor(late).charge(1)
    late.allow(SITE)
    heldTo(late)
  })
})
