// `process.sourceMapsEnabled` and `process.setSourceMapsEnabled` are the flag `module.getSourceMapsSupport` and
// `module.setSourceMapsSupport` keep, not a copy of it: a change through one is seen through the other. The flag is the
// registered slot `Symbol.for('orivon.process.sourceMaps')`, which `globals.ts` (that may import no module) reads and writes
// itself and `module-source-maps.ts` reads and writes through the same object.

import { afterEach, describe, expect, it } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { getSourceMapsSupport, isSourceMapsEnabled, setSourceMapsSupport } from '../module-source-maps.js'

const SLOT = Symbol.for('orivon.process.sourceMaps')

function install (): ShimProcess {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  if (target.process === undefined) throw new Error('setup failed')
  return target.process
}

afterEach(() => { Reflect.deleteProperty(globalThis, SLOT) })

describe('the source maps flag, seen from process and from module', () => {
  it('is off in both until one of them turns it on', () => {
    const page = install()
    expect(page.sourceMapsEnabled).toBe(false)
    expect(isSourceMapsEnabled()).toBe(false)
    expect(getSourceMapsSupport()).toEqual({ enabled: false, nodeModules: false, generatedCode: false })
  })

  it('shows module a change process makes: setSourceMapsEnabled(v) is setSourceMapsSupport(v, { nodeModules: v, generatedCode: v })', () => {
    const page = install()
    page.setSourceMapsEnabled(true)
    expect(isSourceMapsEnabled()).toBe(true)
    expect(getSourceMapsSupport()).toEqual({ enabled: true, nodeModules: true, generatedCode: true })
    page.setSourceMapsEnabled(false)
    expect(isSourceMapsEnabled()).toBe(false)
    expect(getSourceMapsSupport()).toEqual({ enabled: false, nodeModules: false, generatedCode: false })

    page.setSourceMapsEnabled(true)
    const throughProcess = getSourceMapsSupport()
    setSourceMapsSupport(true, { nodeModules: true, generatedCode: true })
    expect(getSourceMapsSupport()).toEqual(throughProcess)
  })

  it('shows process a change module makes, whatever the options say', () => {
    const page = install()
    setSourceMapsSupport(true)
    expect(page.sourceMapsEnabled).toBe(true)
    setSourceMapsSupport(true, { nodeModules: true })
    expect(page.sourceMapsEnabled).toBe(true)
    setSourceMapsSupport(false, { nodeModules: true, generatedCode: true })
    expect(page.sourceMapsEnabled).toBe(false)
  })

  it('reaches a process installed later, and every process there is, through the one slot', () => {
    const first = install()
    setSourceMapsSupport(true, { generatedCode: true })
    const second = install()
    expect([first.sourceMapsEnabled, second.sourceMapsEnabled]).toEqual([true, true])
    second.setSourceMapsEnabled(false)
    expect([first.sourceMapsEnabled, isSourceMapsEnabled()]).toEqual([false, false])
  })

  it('hands module one frozen object with no prototype from either writer, as Node\'s getSourceMapsSupport does', () => {
    const page = install()
    page.setSourceMapsEnabled(true)
    const viaProcess = getSourceMapsSupport()
    expect(Object.getPrototypeOf(viaProcess)).toBeNull()
    expect(Object.isFrozen(viaProcess)).toBe(true)
    expect(getSourceMapsSupport()).toBe(viaProcess)
    setSourceMapsSupport(true)
    const viaModule = getSourceMapsSupport()
    expect(viaModule).not.toBe(viaProcess)
    expect(Object.getPrototypeOf(viaModule)).toBeNull()
    expect(Object.isFrozen(viaModule)).toBe(true)
    expect(Reflect.get(globalThis, SLOT)).toBe(viaModule)
  })

  it('refuses a value that is no boolean the same way from either side', () => {
    const page = install()
    const text = (fn: () => unknown): string => { try { fn() } catch (error) { return (error as Error).message } return 'returned' }
    for (const value of [1, undefined, 'x', null]) {
      expect(text(() => page.setSourceMapsEnabled(value as unknown as boolean))).toBe(text(() => { setSourceMapsSupport(value as unknown as boolean) }))
    }
    expect(page.sourceMapsEnabled).toBe(false)
  })
})
