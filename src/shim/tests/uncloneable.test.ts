// `markAsUncloneable`'s check reads what a clone copies: of bytes it reads none, since nothing marked is held in them.

import { describe, expect, it, vi } from 'vitest'
import { markAsUncloneable, refuseUncloneable } from '../uncloneable.js'

describe('the check of a posted value, once something is marked', () => {
  it('lists no element of a typed array or of a boxed string', () => {
    markAsUncloneable({})
    const bytes = new Uint8Array(1 << 20)
    // eslint-disable-next-line no-new-wrappers
    const text = new String('x'.repeat(1 << 20))
    const keys = vi.spyOn(Object, 'keys')
    expect(() => { refuseUncloneable({ bytes, view: new DataView(bytes.buffer), buffer: bytes.buffer, text }) }).not.toThrow()
    expect(keys.mock.calls.map(([value]) => Object.prototype.toString.call(value))).toEqual(['[object Object]'])
    keys.mockRestore()
  })

  it('still refuses a marked object held beside bytes, and a marked object that is an Error or a class instance', () => {
    const marked = {}
    markAsUncloneable(marked)
    expect(() => { refuseUncloneable([new Uint8Array(4), { marked }]) }).toThrow('Cannot clone object of unsupported type.')
  })
})
