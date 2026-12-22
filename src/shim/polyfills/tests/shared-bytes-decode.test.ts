// Text read from shared memory, which a thread's ring buffer is: Node's decoder takes it and a page's refuses it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeBytes } from '../buffer-encodings.js'
import { StringDecoder } from '../string-decoder.js'

const real = TextDecoder.prototype.decode

afterEach(() => { vi.restoreAllMocks() })

describe('utf8 in shared memory, on a page', () => {
  it('is copied before it is decoded', () => {
    vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (this: TextDecoder, input, options) {
      if (ArrayBuffer.isView(input) && input.buffer instanceof SharedArrayBuffer) throw new TypeError('The provided ArrayBufferView value must not be shared.')
      return real.call(this, input, options)
    })
    const bytes = new Uint8Array(new SharedArrayBuffer(2))
    bytes.set([104, 105])
    expect(decodeBytes(bytes, 'utf8', 0, 2)).toBe('hi')
    expect(new StringDecoder('utf8').write(bytes as never)).toBe('hi')
  })
})
