// process.getActiveResourcesInfo, _getActiveHandles and _getActiveRequests: what keeps Node's event loop alive, as far as
// the shim started it. The shim's own timers and immediates are read from their tables; every other resource a module
// starts is registered under Symbol.for('orivon.process.resources'). Node's type names and its order (requests, handles,
// timeouts, immediates) are what the running Node reported when measured.

import { describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../globals.js'
import type { ProcessResources, ShimProcess } from '../globals-types.js'

function install (): GlobalsTarget & { process: ShimProcess } {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  return target as GlobalsTarget & { process: ShimProcess }
}

const registryOf = (target: GlobalsTarget): ProcessResources =>
  (target as unknown as Record<symbol, ProcessResources>)[Symbol.for('orivon.process.resources')] as ProcessResources

describe('timers and immediates', () => {
  it('lists nothing when nothing is pending, and no handles or requests', () => {
    const { process } = install()
    expect(process.getActiveResourcesInfo()).toEqual([])
    expect(process._getActiveHandles()).toEqual([])
    expect(process._getActiveRequests()).toEqual([])
  })

  it('lists a pending timeout and a pending interval as \'Timeout\', once each, and no handle', () => {
    const { process, setTimeout, setInterval, clearTimeout, clearInterval } = install()
    const timeout = setTimeout?.(() => {}, 100_000)
    expect(process.getActiveResourcesInfo()).toEqual(['Timeout'])
    const interval = setInterval?.(() => {}, 100_000)
    const second = setTimeout?.(() => {}, 100_000)
    expect(process.getActiveResourcesInfo()).toEqual(['Timeout', 'Timeout', 'Timeout'])
    expect(process._getActiveHandles()).toEqual([])
    clearInterval?.(interval)
    clearTimeout?.(second)
    expect(process.getActiveResourcesInfo()).toEqual(['Timeout'])
    clearTimeout?.(timeout)
    expect(process.getActiveResourcesInfo()).toEqual([])
  })

  it('does not list a timeout that was unref\'d, until it is ref\'d again', () => {
    const { process, setTimeout, clearTimeout } = install()
    const timeout = setTimeout?.(() => {}, 100_000)
    timeout?.unref()
    expect(process.getActiveResourcesInfo()).toEqual([])
    timeout?.ref()
    expect(process.getActiveResourcesInfo()).toEqual(['Timeout'])
    clearTimeout?.(timeout)
  })

  it('stops listing a timeout once it has fired', async () => {
    const { process, setTimeout } = install()
    const fired = new Promise<void>((resolve) => { setTimeout?.(resolve, 1) })
    expect(process.getActiveResourcesInfo()).toEqual(['Timeout'])
    await fired
    expect(process.getActiveResourcesInfo()).toEqual([])
  })

  it('lists a pending immediate, and not one that ran, was cleared or was unref\'d', async () => {
    const { process, setImmediate, clearImmediate } = install()
    const ran = new Promise<void>((resolve) => { setImmediate?.(resolve) })
    expect(process.getActiveResourcesInfo()).toEqual(['Immediate'])
    await ran
    expect(process.getActiveResourcesInfo()).toEqual([])
    clearImmediate?.(setImmediate?.(() => {}))
    expect(process.getActiveResourcesInfo()).toEqual([])
    setImmediate?.(() => {})?.unref()
    expect(process.getActiveResourcesInfo()).toEqual([])
  })
})

describe('what a module registers', () => {
  it('is the same registry the realm\'s global exposes, with add and remove', () => {
    const target = install()
    expect(Object.keys(registryOf(target)).sort()).toEqual(['add', 'remove'])
  })

  it('lists handles by their kind and returns their owners, and drops an owner with remove', () => {
    const target = install()
    const registry = registryOf(target)
    const child = { pid: 2 }
    registry.add('ProcessWrap', child)
    expect(target.process.getActiveResourcesInfo()).toEqual(['ProcessWrap'])
    expect(target.process._getActiveHandles()).toEqual([child])
    expect(target.process._getActiveRequests()).toEqual([])
    registry.remove(child)
    expect(target.process.getActiveResourcesInfo()).toEqual([])
    expect(target.process._getActiveHandles()).toEqual([])
  })

  it('treats a kind named like Node\'s requests as a request', () => {
    const target = install()
    const registry = registryOf(target)
    const read = {}
    const connect = {}
    const server = {}
    registry.add('FSReqCallback', read)
    registry.add('TCPServerWrap', server)
    registry.add('TCPConnectWrap', connect)
    expect(target.process._getActiveRequests()).toEqual([read, connect])
    expect(target.process._getActiveHandles()).toEqual([server])
  })

  it('lists requests, then handles, then timeouts, then immediates, as Node does', () => {
    const target = install()
    const registry = registryOf(target)
    const timer = target.setTimeout?.(() => {}, 100_000)
    const immediate = target.setImmediate?.(() => {})
    registry.add('PipeWrap', {})
    registry.add('FSReqCallback', {})
    registry.add('ProcessWrap', {})
    expect(target.process.getActiveResourcesInfo()).toEqual(['FSReqCallback', 'PipeWrap', 'ProcessWrap', 'Timeout', 'Immediate'])
    target.clearTimeout?.(timer)
    target.clearImmediate?.(immediate)
  })

  it('leaves out an owner that says it is unref\'d, and counts one that says it is not', () => {
    const target = install()
    const registry = registryOf(target)
    let held = false
    registry.add('MessagePort', { hasRef: () => held })
    registry.add('ProcessWrap', {})
    expect(target.process.getActiveResourcesInfo()).toEqual(['ProcessWrap'])
    held = true
    expect(target.process.getActiveResourcesInfo()).toEqual(['MessagePort', 'ProcessWrap'])
  })

  it('removes every entry an owner added', () => {
    const target = install()
    const registry = registryOf(target)
    const owner = {}
    registry.add('PipeWrap', owner)
    registry.add('PipeWrap', owner)
    registry.add('ProcessWrap', owner)
    registry.remove(owner)
    expect(target.process.getActiveResourcesInfo()).toEqual([])
  })

  it('keeps each install\'s resources apart', () => {
    const first = install()
    const second = install()
    registryOf(first).add('ProcessWrap', {})
    expect(first.process.getActiveResourcesInfo()).toEqual(['ProcessWrap'])
    expect(second.process.getActiveResourcesInfo()).toEqual([])
  })

  it('answers with no argument, as Node\'s do', () => {
    const { process } = install()
    for (const member of ['getActiveResourcesInfo', '_getActiveHandles', '_getActiveRequests'] as const) expect(process[member].length, member).toBe(0)
  })
})
