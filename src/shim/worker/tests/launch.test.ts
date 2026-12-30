// A child's Worker starts from the runtime unpacked out of the bundle, once for the realm: off the thread where the start
// can wait, and on it for one that cannot.

import { resolveObjectURL } from 'node:buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import wasixRuntime from '../runtime-wasix.generated.json'
import { runtimeSource, unpack } from './support/runtime-source.js'

const started: string[] = []

beforeEach(() => {
  started.length = 0
  vi.resetModules()
  vi.stubGlobal('Worker', class { constructor (address: string) { started.push(address) } addEventListener (): void {} })
})

const textOf = async (address: string): Promise<string> => await resolveObjectURL(address)!.text()

describe('the launcher of the packed runtime', () => {
  it('unpacks off the thread for a start that can wait, once, and starts from what it unpacked', async () => {
    const launch = await import('../launch.js')
    const first = launch.loadChildRuntime()
    expect(first).toBeInstanceOf(Promise)
    expect(launch.loadChildRuntime()).toBe(first)
    await first
    expect(launch.loadChildRuntime()).toBeUndefined()
    launch.createChildWorker('a')
    launch.createChildWorker('b')
    expect(started).toEqual([launch.childWorkerUrl(), launch.childWorkerUrl()])
    expect(await textOf(started[0]!) === runtimeSource).toBe(true)
    expect(resolveObjectURL(started[0]!)!.type).toBe('text/javascript')
  })

  it('starts in the same turn where nothing was unpacked before', async () => {
    const launch = await import('../launch.js')
    launch.createChildWorker('a')
    launch.createChildWorker('b', true)
    expect(started).toHaveLength(2)
    expect(await textOf(started[0]!) === runtimeSource).toBe(true)
    expect(await textOf(started[1]!) === unpack(wasixRuntime.packed)).toBe(true)
  })

  it('keeps the address of a start made while it was still unpacking', async () => {
    const launch = await import('../launch.js')
    const loading = launch.loadChildRuntime()
    const address = launch.childWorkerUrl()
    await loading
    expect(launch.childWorkerUrl()).toBe(address)
  })

  it('unpacks on the thread where the platform cannot unpack off it', async () => {
    vi.stubGlobal('DecompressionStream', undefined)
    const launch = await import('../launch.js')
    expect(launch.loadChildRuntime()).toBeUndefined()
    launch.createChildWorker('a')
    expect(await textOf(started[0]!) === runtimeSource).toBe(true)
    vi.unstubAllGlobals()
  })
})
