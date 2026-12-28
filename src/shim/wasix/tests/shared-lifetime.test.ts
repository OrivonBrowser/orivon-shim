// The life of a file mapped shared, driven one step after another: what runs while it loads, while it is written back,
// while its pages are given back and while its process ends.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Gone } from '../kernel/call.js'
import { Descriptors } from '../kernel/descriptors.js'
import { createKernel } from '../kernel/kernel.js'
import { mappingsFor } from '../kernel/shared/mappings.js'
import type { Kernel, KernelOptions, Process, Program } from '../kernel/types.js'
import type { FromGuest, GuestWorker } from '../messages.js'
import { PROT_READ, program, settle, store, world } from './support/shared-world.js'

afterEach(() => { vi.useRealTimers() })

describe('a region that is given back', () => {
  it('is not read again by a write-back that was still to come', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const disk = store('the file before')
    const w = world(disk.file)
    const at = await w.mmap(4096)
    w.put(at, 'THE FILE AFTER!')
    const gone = w.munmap(at, 4096)
    vi.advanceTimersByTime(1000)
    await gone
    await settle()
    expect(disk.text()).toBe('THE FILE AFTER!')
    expect(disk.log).toEqual(['close'])
  })

  it('answers a read under way with the file, not with cleared pages', async () => {
    const disk = store('the bytes of the file')
    const w = world(disk.file)
    const at = await w.mmap(4096)
    disk.file.node.changes++
    const reading = disk.hold('stat')
    const read = disk.file.readAt(0, 21)
    await reading
    await w.munmap(at, 4096).catch(() => {})
    await settle()
    disk.release('stat')
    expect(new TextDecoder().decode(await read)).toBe('the bytes of the file')
  })
})

describe('the order of write-back, ftruncate and write', () => {
  it('lets ftruncate after munmap keep the length asked', async () => {
    const disk = store('')
    await disk.file.setSize(1 << 20)
    const w = world(disk.file)
    const at = await w.mmap(1 << 20)
    w.put(at, 'x'.repeat(5000))
    await w.munmap(at, 1 << 20)
    await disk.file.setSize(5000)
    await settle()
    expect(disk.size()).toBe(5000)
    expect(disk.text()).toBe('x'.repeat(5000))
  })

  it('keeps the length of an ftruncate made while a write-back runs', async () => {
    const disk = store('')
    await disk.file.setSize(1 << 20)
    const w = world(disk.file)
    const at = await w.mmap(1 << 20)
    w.put(at, 'x'.repeat(5000))
    const synced = w.msync(at, 4096)
    const cut = disk.file.setSize(100)
    await Promise.all([synced, cut])
    await settle()
    expect(disk.size()).toBe(100)
  })

  it('does not write an older piece over a write made meanwhile', async () => {
    const disk = store('aaaaaaaa')
    const w = world(disk.file)
    const at = await w.mmap(4096)
    w.put(at, 'bbbbbbbb')
    const writing = disk.hold('write')
    const synced = w.msync(at, 4096)
    await writing
    const written = disk.file.writeAt(0, new TextEncoder().encode('cccc'))
    await settle()
    disk.release('write')
    await Promise.all([synced, written])
    expect(disk.text()).toBe('ccccbbbb')
    expect(w.seen(at, 8)).toBe('ccccbbbb')
  })
})

describe('a mapping being made', () => {
  it('has what was written to the file while it loaded', async () => {
    const disk = store('old bytes')
    const w = world(disk.file)
    const loading = disk.hold('read')
    const mapping = w.mmap(4096)
    await loading
    const written = disk.file.writeAt(0, new TextEncoder().encode('new'))
    await settle()
    disk.release('read')
    const at = await mapping
    await written
    expect(w.seen(at, 9)).toBe('new bytes')
    expect(disk.text()).toBe('new bytes')
  })

  it('is taken down again when its program ended while the file loaded', async () => {
    const disk = store('bytes')
    const w = world(disk.file)
    const loading = disk.hold('read')
    const mapping = w.mmap(4096)
    await loading
    w.thread.ended = true
    disk.release('read')
    await expect(mapping).rejects.toBeInstanceOf(Gone)
    await vi.waitFor(() => { expect(disk.log).toEqual(['close']) }, 5000)
    expect(w.mappings.of(w.process)).toEqual([])
  })
})

describe('what was written through a mapping', () => {
  it('reaches the file of a mapping made to be read, as after mprotect', async () => {
    const disk = store('before')
    const w = world(disk.file)
    const at = await w.mmap(4096, PROT_READ)
    w.put(at, 'after!')
    await w.msync(at, 4096)
    expect(disk.text()).toBe('after!')
  })

  it('is waited for after the end of the process', async () => {
    const disk = store('before')
    const w = world(disk.file)
    const at = await w.mmap(4096)
    w.put(at, 'after!')
    w.exit()
    await w.mappings.written()
    expect(disk.text()).toBe('after!')
  })
})

/** A kernel whose Workers only remember what they were told, so that a test says when a thread has left. */
function family () {
  const workers: Array<GuestWorker & { run?: boolean }> = []
  const kernel = createKernel({
    wasm: WebAssembly,
    pid: 1,
    createWorker: () => {
      const worker = { onmessage: null, onerror: null, terminate: () => {}, postMessage: () => { worker.run = true } } as unknown as GuestWorker & { run?: boolean }
      workers.push(worker)
      return worker
    }
  } as unknown as KernelOptions)
  const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
  const shares = {
    module,
    path: '/program',
    info: { types: [], exports: [], imports: [{ kind: 'memory', module: 'env', name: 'memory', limits: { shared: true, minimum: 1, maximum: 1 } }, ...program.info.imports] }
  } as unknown as Program
  const start = (parent?: Process): Process => kernel.startProcess({ program: shares, args: [], env: [], cwd: '/', fds: new Descriptors(), parent })
  /** The Worker of `process`'s thread says it has left. */
  const leave = (index: number): void => {
    workers.filter((worker) => worker.run === true)[index]?.onmessage?.({ data: { type: 'idle' } as FromGuest } as MessageEvent<FromGuest>)
  }
  return { kernel, start, leave }
}

describe('the mappings of an ended process', () => {
  it('stay until no thread of it can still write to them', async () => {
    const { kernel, start, leave } = family()
    const parent = start()
    const child = start(parent)
    const mappings = mappingsFor(kernel)
    const region = mappings.anonymous(4096)
    mappings.map(parent, region, region.address, 4096)
    mappings.map(child, region, region.address, 4096)
    kernel.endProcess(child, { signal: 9 })
    expect(region.maps).toBe(2)
    expect(mappings.of(child)).toEqual([])
    leave(1)
    expect(region.maps).toBe(1)
    kernel.close()
    await kernel.ended
    expect(region.maps).toBe(0)
  })
})
