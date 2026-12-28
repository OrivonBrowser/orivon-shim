import { describe, expect, it } from 'vitest'
import { importObject } from '../guest/link.js'
import type { Guest } from '../guest/types.js'

describe('a program\'s import object', () => {
  it('keeps a module or a member named like an inherited property as a name of its own', () => {
    const names = [['constructor', 'mark'], ['__proto__', 'mark'], ['env', 'toString']]
    const imports = names.map(([module, name]) => ({ module, name, kind: 'function' }))
    const guest = { run: { info: { imports } } } as unknown as Guest
    const made = importObject(guest, (module, name) => `${module}.${name}`) as unknown as Record<string, Record<string, unknown>>
    for (const [module, name] of names as [string, string][]) {
      expect(Object.hasOwn(made, module)).toBe(true)
      expect(made[module]?.[name]).toBe(`${module}.${name}`)
    }
    expect(Object.hasOwn(Object, 'mark')).toBe(false)
    expect(Object.hasOwn(Object.prototype, 'mark')).toBe(false)
  })
})
