// `timers` forwards each call to the page's own timer function, read at the moment of the call, and hands back whatever
// that returns. A page's `setTimeout` and `setInterval` return numbers, so the handle has no `unref`, `ref` or
// `hasRef`, and `.unref()` throws; the shim's own `setImmediate` returns a number too. Node's handles are objects.
// The page's timers are stood in for by functions that return numbers, as a browser's do.

import * as nodeTimers from 'node:timers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import timers, { setImmediate, setInterval, setTimeout } from '../timers.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../globals.js'

const noop = (): void => {}

/** The page: `setTimeout`, `setInterval` and `setImmediate` answer numbers, and call back through a list a test drains. */
function stubPageTimers (): void {
  let next = 100
  vi.stubGlobal('setTimeout', (_fn: unknown, _ms?: number) => next++)
  vi.stubGlobal('setInterval', (_fn: unknown, _ms?: number) => next++)
  vi.stubGlobal('setImmediate', (_fn: unknown) => next++)
}

afterEach(() => { vi.unstubAllGlobals() })

describe('the handles the timers module returns on a page', () => {
  it('are numbers', () => {
    stubPageTimers()
    expect(typeof setTimeout(noop, 1)).toBe('number')
    expect(typeof setInterval(noop, 1)).toBe('number')
    expect(typeof setImmediate(noop)).toBe('number')
    expect(typeof timers.setTimeout(noop, 1)).toBe('number')
  })

  it('throw on unref, because a number has no such method', () => {
    stubPageTimers()
    for (const handle of [setTimeout(noop, 1), setInterval(noop, 1), setImmediate(noop)]) {
      expect(() => (handle as unknown as { unref: () => void }).unref()).toThrow(TypeError)
      expect((handle as unknown as { ref?: unknown }).ref).toBeUndefined()
      expect((handle as unknown as { hasRef?: unknown }).hasRef).toBeUndefined()
    }
  })

  it('are objects with unref in Node, which is the difference', () => {
    const handle = nodeTimers.setTimeout(noop, 1)
    try {
      expect(typeof handle).toBe('object')
      expect(() => handle.unref()).not.toThrow()
    } finally {
      nodeTimers.clearTimeout(handle)
    }
  })
})

describe('the setImmediate the shim installs on a page', () => {
  it('returns a number, so unref throws, and clearImmediate takes the number back', () => {
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const handle = (target.setImmediate as (fn: () => void) => unknown)(noop)
    expect(typeof handle).toBe('number')
    expect(() => (handle as unknown as { unref: () => void }).unref()).toThrow(TypeError)
    expect(() => (target.clearImmediate as (handle: unknown) => void)(handle)).not.toThrow()
  })
})
