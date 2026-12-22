import { describe, expect, it } from 'vitest'
import { pinNames } from '../pin-names.js'

describe('pinNames', () => {
  it('names an export, a static method, a function inside an exported object and a prototype method', () => {
    class Thing { static make (): Thing { return new Thing() } go (): void {} }
    const root = { Thing, helpers: { run: (): void => {} }, plain: function plain2 (): void {} }
    expect(pinNames(root, { Thing: 'Thing', 'Thing.make': 'make', 'Thing#go': 'go', 'helpers.run': 'run', plain: 'plain' })).toBe(root)
    expect([Thing.name, Thing.make.name, Thing.prototype.go.name, root.helpers.run.name, root.plain.name]).toEqual(['Thing', 'make', 'go', 'run', 'plain'])
  })

  it('names the root itself and leaves a path that reaches no function alone', () => {
    const root = Object.assign(function EventEmitter2 () {}, { count: 3 })
    pinNames(root, { '(default)': 'EventEmitter', count: 'count', missing: 'missing', 'missing.deep': 'deep', 'missing#deep': 'deep', 'count.deep': 'deep' })
    expect(root.name).toBe('EventEmitter')
    expect(root.count).toBe(3)
  })

  it('keeps the property configurable, so a later pin or a bundler can still rename it', () => {
    const fn = function a () {}
    pinNames({ fn }, { fn: 'b' })
    expect(Object.getOwnPropertyDescriptor(fn, 'name')).toEqual({ value: 'b', writable: false, enumerable: false, configurable: true })
  })
})
