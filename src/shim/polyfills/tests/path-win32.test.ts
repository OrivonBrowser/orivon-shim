// `path` and `path/posix` are one module over path-browserify, which is POSIX only. Node's `path.win32` is a whole second
// implementation; here it is a function with no members, so a program that reaches for the Windows flavour meets a
// bare TypeError at the call, not an error that names it. `matchesGlob` and `_makeLong` do refuse by name.

import nodePath from 'node:path'
import { describe, expect, it } from 'vitest'
import path, * as pathNamespace from '../path.js'

const win32 = (path as unknown as { win32: Record<string, unknown> }).win32

describe('path.win32', () => {
  it('reads as a function with no members of its own', () => {
    expect(typeof win32).toBe('function')
    expect(Object.getOwnPropertyNames(win32).sort()).toEqual(['length', 'name', 'prototype'])
    expect(typeof nodePath.win32).toBe('object')
  })

  it('has none of the members Node\'s win32 has', () => {
    const present = Object.keys(nodePath.win32).filter((member) => win32[member] !== undefined)
    expect(present).toEqual([])
    expect(Object.keys(nodePath.win32).length).toBeGreaterThan(10)
  })

  it('throws a bare TypeError, not a refusal, when a member is called', () => {
    const join = (): unknown => (win32 as { join: (...parts: string[]) => string }).join('a', 'b')
    expect(join).toThrow(TypeError)
    expect(join).toThrow(/is not a function/)
    expect(join).not.toThrow(expect.objectContaining({ name: 'OrivonShimError' }))
    expect(nodePath.win32.join('a', 'b')).toBe('a\\b')
  })

  it('is no named export, so a named import of it reads undefined', () => {
    expect((pathNamespace as Record<string, unknown>).win32).toBeUndefined()
  })
})

describe('the members of path that refuse by name', () => {
  it.each(['matchesGlob', '_makeLong'])('%s', (member) => {
    const refusing = (path as unknown as Record<string, () => unknown>)[member] as () => unknown
    expect(refusing).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: `path.${member}` }))
    expect(typeof (nodePath as unknown as Record<string, unknown>)[member]).toBe('function')
  })

  it('and path/posix is the same module, so the same holds there', async () => {
    const posix = (path as unknown as { posix: Record<string, unknown> }).posix
    expect(posix).toBe(path)
    expect(typeof (posix.win32 as unknown)).toBe('function')
  })
})
