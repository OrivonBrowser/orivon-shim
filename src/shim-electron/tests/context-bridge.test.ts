import { afterEach, describe, expect, it, vi } from 'vitest'
import { contextBridgeModule, createContextBridge, type ContextBridge } from '../context-bridge.js'
import type { RealmGlobal } from '../seams.js'
import { composeParts, fakeEnv, manualTasks } from './support/seam-fakes.js'

afterEach(() => { vi.restoreAllMocks() })

const refusal = (run: () => void): { name?: string, reason?: string, api?: string, message?: string } => {
  try { run() } catch (error) { return error as { name: string } }
  throw new Error('expected a throw')
}

describe('contextBridge', () => {
  it('exposeInMainWorld puts the same object on the page\'s window: no copy, no freeze', () => {
    const global: RealmGlobal = {}
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = { marks: ['preload'], read: () => 'note' }
    createContextBridge(global).exposeInMainWorld('toy', api)
    expect(global.toy).toBe(api)
    expect(Object.isFrozen(api)).toBe(false)
    expect(warned).not.toHaveBeenCalled()
  })

  it('throws as Electron does for a key it has already exposed, and keeps the first object', () => {
    const global: RealmGlobal = {}
    const bridge = createContextBridge(global)
    const first = { n: 1 }
    bridge.exposeInMainWorld('api', first)
    const thrown = refusal(() => { bridge.exposeInMainWorld('api', { n: 2 }) })
    expect([thrown.name, thrown.reason, thrown.api]).toEqual(['ElectronShimError', 'invalid-usage', 'contextBridge.exposeInMainWorld'])
    expect(thrown.message).toContain('Cannot bind an API on top of an existing property on the window object')
    expect(thrown.message).toContain("'api'")
    expect(global.api).toBe(first)
  })

  it('replaces a global the page already has, and says so once on the console', () => {
    const global: RealmGlobal = Object.assign(Object.create({ inherited: 'from the prototype' }) as RealmGlobal, { process: { platform: 'linux' } })
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const bridge = createContextBridge(global)
    const safe = { platform: 'web' }
    bridge.exposeInMainWorld('process', safe)
    bridge.exposeInMainWorld('inherited', 1)
    bridge.exposeInMainWorld('fresh', 2)
    expect([global.process, global.inherited, global.fresh]).toEqual([safe, 1, 2])
    expect(warned).toHaveBeenCalledTimes(2)
    expect(String(warned.mock.calls[0]?.[0])).toContain("'process'")
    expect(String(warned.mock.calls[1]?.[0])).toContain("'inherited'")
  })

  it('copies an argument\'s own `__proto__` key as data, leaving the copy\'s prototype alone', () => {
    const arg = JSON.parse('{"__proto__":{"admin":true}}') as unknown
    const seen = createContextBridge({}).executeInMainWorld({ func: ((value: object) => [Object.keys(value), Object.getPrototypeOf(value) === Object.prototype]) as never, args: [arg] })
    expect(seen).toEqual([['__proto__'], true])
  })

  it('exposeInIsolatedWorld does the same in the one world there is, whatever the world id', () => {
    const global: RealmGlobal = {}
    const bridge = createContextBridge(global)
    const api = { n: 1 }
    bridge.exposeInIsolatedWorld(1004, 'isolated', api)
    expect(global.isolated).toBe(api)
    expect(refusal(() => { bridge.exposeInMainWorld('isolated', {}) }).reason).toBe('invalid-usage')
    bridge.exposeInMainWorld('shared', api)
    expect(refusal(() => { bridge.exposeInIsolatedWorld(999, 'shared', {}) }).api).toBe('contextBridge.exposeInIsolatedWorld')
  })

  it('throws by name for a global the page does not let go of', () => {
    const global: RealmGlobal = Object.freeze({ top: 'the window' })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const thrown = refusal(() => { createContextBridge(global).exposeInMainWorld('top', {}) })
    expect([thrown.name, thrown.reason]).toEqual(['ElectronShimError', 'invalid-usage'])
    expect(thrown.message).toContain("'top'")
    expect(global.top).toBe('the window')
  })

  it('is one export of electron, bound to the realm of the runtime it is composed into', () => {
    const env = fakeEnv(manualTasks())
    const { contextBridge } = contextBridgeModule(composeParts(env)) as { contextBridge: ContextBridge }
    contextBridge.exposeInMainWorld('fromPreload', 'value')
    expect(env.global.fromPreload).toBe('value')
  })
})
