// The flag `module.setSourceMapsSupport` writes and `module.getSourceMapsSupport` reads, against Node's own. Node runs in
// a child process: turning source maps on there changes how it writes its own errors.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { getSourceMapsSupport, isSourceMapsEnabled, setSourceMapsSupport } from '../module-source-maps.js'

const { steps } = createRequire(import.meta.url)('./module-source-maps-cases.cjs') as { steps: (target: object, extra?: () => object) => unknown[] }
const NODE_SIDE = fileURLToPath(new URL('./module-source-maps-node.cjs', import.meta.url))

/** What Node's own `module` answers to `which` of module-source-maps-node.cjs, in a child process of its own. */
function nodeAnswer (which: 'steps' | 'functions'): unknown {
  return JSON.parse(execFileSync(process.execPath, [NODE_SIDE, which], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })) as unknown
}

describe('the source maps flag', () => {
  beforeEach(() => { setSourceMapsSupport(false) })

  it('answers each call and holds the state after it as Node does', () => {
    const node = (nodeAnswer('steps') as Array<Record<string, unknown>>).map((step) => { const { enabled: _enabled, ...rest } = step; return rest })
    const shim = steps({ getSourceMapsSupport, setSourceMapsSupport })
    expect(shim).toStrictEqual(node)
    expect(JSON.stringify(shim)).toContain('"enabled":true')
  })

  it('is the flag `process.sourceMapsEnabled` reads, set to what the call said', () => {
    const node = nodeAnswer('steps') as Array<{ state: { enabled: boolean }, enabled: boolean }>
    for (const step of node) expect(step.enabled, JSON.stringify(step)).toBe(step.state.enabled)
    setSourceMapsSupport(true)
    expect(isSourceMapsEnabled()).toBe(true)
    setSourceMapsSupport(false)
    expect(isSourceMapsEnabled()).toBe(false)
  })

  it('has the length and name of Node\'s functions', () => {
    const node = nodeAnswer('functions')
    expect([getSourceMapsSupport, setSourceMapsSupport].map((fn) => [fn.name, fn.length])).toStrictEqual(node)
  })

  it('hands out a frozen object that cannot be written to', () => {
    setSourceMapsSupport(true, { nodeModules: true })
    const state = getSourceMapsSupport() as { enabled: boolean }
    expect(() => { 'use strict'; state.enabled = false }).toThrow(TypeError)
    expect(getSourceMapsSupport()).toStrictEqual(state)
    setSourceMapsSupport(false)
    expect(getSourceMapsSupport()).not.toBe(state)
    expect(state.enabled).toBe(true)
  })
})
