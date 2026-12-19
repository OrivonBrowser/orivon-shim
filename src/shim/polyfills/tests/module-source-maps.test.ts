// The flag `module.setSourceMapsSupport` writes and `module.getSourceMapsSupport` reads, against Node's own. Node runs in
// a child process: turning source maps on there changes how it writes its own errors.

import { execFileSync } from 'node:child_process'
import { beforeEach, describe, expect, it } from 'vitest'
import { getSourceMapsSupport, isSourceMapsEnabled, setSourceMapsSupport } from '../module-source-maps.js'

/** Calls made one after the other on `module`, each given as the code that makes it. */
const CALLS = [
  'getSourceMapsSupport()',
  'setSourceMapsSupport()',
  'setSourceMapsSupport(1)',
  "setSourceMapsSupport('true')",
  'setSourceMapsSupport(null)',
  'setSourceMapsSupport(true, null)',
  'setSourceMapsSupport(true, 1)',
  "setSourceMapsSupport(true, 'x')",
  'setSourceMapsSupport(true, [])',
  'setSourceMapsSupport(true, () => {})',
  'setSourceMapsSupport(true, function named () {})',
  'setSourceMapsSupport(true, { nodeModules: 1 })',
  "setSourceMapsSupport(true, { nodeModules: 'yes' })",
  'setSourceMapsSupport(true, { nodeModules: null })',
  'setSourceMapsSupport(true, { generatedCode: {} })',
  'setSourceMapsSupport(true, { nodeModules: true, generatedCode: 5 })',
  'setSourceMapsSupport(true, { nodeModules: undefined })',
  'setSourceMapsSupport(true)',
  'setSourceMapsSupport(true, { nodeModules: true })',
  'setSourceMapsSupport(true, { generatedCode: true, other: 1 })',
  'setSourceMapsSupport(true, { nodeModules: true, generatedCode: true })',
  'setSourceMapsSupport(false, { nodeModules: true })',
  'setSourceMapsSupport(true, Object.create({ nodeModules: true }))',
  'setSourceMapsSupport(true, Object.create(null))',
  'setSourceMapsSupport(true, new Map())',
  'setSourceMapsSupport(false)',
  'setSourceMapsSupport(true, { get nodeModules () { return true } })',
  'setSourceMapsSupport(false, undefined)',
  'setSourceMapsSupport(true, { nodeModules: true }, 3)'
]

type ModuleLike = Record<'getSourceMapsSupport' | 'setSourceMapsSupport', (...args: never[]) => unknown>

/** What a call answered, as plain data: the value it returned or the error it threw, and the state afterwards. */
function steps (target: ModuleLike): unknown[] {
  return CALLS.map((code) => {
    let outcome: unknown
    try {
      const value = new Function('m', `const { getSourceMapsSupport, setSourceMapsSupport } = m; return ${code}`)(target) as unknown
      outcome = { returned: value === undefined ? 'undefined' : JSON.parse(JSON.stringify(value)) as unknown }
    } catch (error) {
      const thrown = error as { name?: string, code?: string, message?: string }
      outcome = { threw: [thrown.name, thrown.code, thrown.message] }
    }
    const state = target.getSourceMapsSupport() as object
    return { code, outcome, state: { ...state }, keys: Object.keys(state), prototype: Object.getPrototypeOf(state) === null, frozen: Object.isFrozen(state), same: state === target.getSourceMapsSupport() }
  })
}

function nodeSteps (): unknown[] {
  const child = `
    const m = require('module')
    const CALLS = ${JSON.stringify(CALLS)}
    const out = CALLS.map((code) => {
      let outcome
      try {
        const value = new Function('m', 'const { getSourceMapsSupport, setSourceMapsSupport } = m; return ' + code)(m)
        outcome = { returned: value === undefined ? 'undefined' : JSON.parse(JSON.stringify(value)) }
      } catch (error) { outcome = { threw: [error.name, error.code, error.message] } }
      const state = m.getSourceMapsSupport()
      return { code, outcome, state: { ...state }, keys: Object.keys(state), prototype: Object.getPrototypeOf(state) === null, frozen: Object.isFrozen(state), same: state === m.getSourceMapsSupport(), enabled: process.sourceMapsEnabled }
    })
    console.log(JSON.stringify(out))
  `
  const out = execFileSync(process.execPath, ['-e', child], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } })
  return JSON.parse(out) as unknown[]
}

describe('the source maps flag', () => {
  beforeEach(() => { setSourceMapsSupport(false) })

  it('answers each call and holds the state after it as Node does', () => {
    const node = nodeSteps().map((step) => { const { enabled: _enabled, ...rest } = step as Record<string, unknown>; return rest })
    const shim = steps({ getSourceMapsSupport, setSourceMapsSupport } as unknown as ModuleLike)
    expect(shim).toStrictEqual(node)
    expect(JSON.stringify(shim)).toContain('"enabled":true')
  })

  it('is the flag `process.sourceMapsEnabled` reads, set to what the call said', () => {
    const node = nodeSteps() as Array<{ state: { enabled: boolean }, enabled: boolean }>
    for (const step of node) expect(step.enabled, JSON.stringify(step)).toBe(step.state.enabled)
    setSourceMapsSupport(true)
    expect(isSourceMapsEnabled()).toBe(true)
    setSourceMapsSupport(false)
    expect(isSourceMapsEnabled()).toBe(false)
  })

  it('has the length and name of Node\'s functions', () => {
    const child = "const m = require('module'); console.log(JSON.stringify([m.getSourceMapsSupport, m.setSourceMapsSupport].map((f) => [f.name, f.length])))"
    const node = JSON.parse(execFileSync(process.execPath, ['-e', child], { encoding: 'utf8' })) as unknown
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
