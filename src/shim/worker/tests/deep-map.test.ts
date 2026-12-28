import { describe, expect, it } from 'vitest'
import { mapDeep } from '../deep-map.js'

describe('a copy made by mapDeep', () => {
  it('keeps an own `__proto__` key as data and leaves the prototype alone', () => {
    const value = JSON.parse('{"__proto__":{"admin":true},"mark":{}}') as Record<string, unknown>
    const copy = mapDeep(value, (item) => item === value.mark ? 'converted' : item) as Record<string, unknown>
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype)
    expect(Object.keys(copy)).toEqual(['__proto__', 'mark'])
    expect((copy as { admin?: unknown }).admin).toBeUndefined()
  })
})
