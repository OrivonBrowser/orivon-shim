import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PageBuffer } from '../../tests/support/page-buffer.js'

/** Stands for the page's `Buffer` global: a separate evaluation of the `buffer` package, so a class of its own. */
class GlobalBuffer extends Uint8Array {
  static TYPED_ARRAY_SUPPORT = true
  static alloc (size: number): GlobalBuffer { return new GlobalBuffer(size) }
}

async function freshBufferModule (): Promise<typeof import('../buffer.js')> {
  vi.resetModules()
  return await import('../buffer.js')
}

afterEach(() => { vi.unstubAllGlobals() })

describe('the shim\'s `buffer` module and the page\'s Buffer global', () => {
  it('is the page global when that is the buffer package\'s class, so instanceof agrees across the two', async () => {
    vi.stubGlobal('Buffer', GlobalBuffer)
    const buffer = await freshBufferModule()

    // The class with Node's call form takes the page global's place, over the same prototype.
    expect(buffer.Buffer).toBe(globalThis.Buffer)
    expect(buffer.default.Buffer).toBe(globalThis.Buffer)
    expect(buffer.Buffer.prototype).toBe(GlobalBuffer.prototype)
    expect(buffer.SlowBuffer(2)).toBeInstanceOf(GlobalBuffer)
    expect(() => buffer.SlowBuffer('not a size')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })

  it('keeps the package\'s own class when the global is some other Buffer', async () => {
    const buffer = await freshBufferModule()

    expect(globalThis.Buffer).not.toBe(PageBuffer)
    expect(buffer.Buffer.prototype).toBe(PageBuffer.prototype)
  })

  it('puts Node\'s members on the page\'s own class, so a buffer made before the shim loaded has them too', async () => {
    // A second evaluation of the package, as the page's own preload makes one: a class the shim has not touched yet.
    const require = createRequire(import.meta.url)
    const path = require.resolve('buffer/')
    const evaluated = require.cache[path]
    delete require.cache[path]
    const { Buffer: PageClass } = require('buffer/') as { Buffer: typeof Buffer }
    require.cache[path] = evaluated
    expect(PageClass).not.toBe(PageBuffer)
    const before = PageClass.from([1, 2, 3])
    expect(() => before.toString('base64url' as never)).toThrow()
    vi.stubGlobal('Buffer', PageClass)
    const buffer = await freshBufferModule()

    expect(buffer.Buffer).toBe(globalThis.Buffer)
    expect(buffer.Buffer.prototype).toBe(PageClass.prototype)
    expect(before.toString('base64url')).toBe('AQID')
    const made = PageClass.from('page')
    expect(made).toBeInstanceOf(PageClass)
    expect(Object.getPrototypeOf(made)).toBe(PageClass.prototype)
    expect(made.constructor).toBe(buffer.Buffer)
    expect(PageClass.alloc(3).filter(() => true).constructor).toBe(buffer.Buffer)
    expect(PageClass.poolSize).toBe(8192)
  })
})

// A287: Node's buffer.File is the platform's own File class, same as Blob --
// not a gap this shim leaves open, so it must be the real class, both named
// and on the default export, never the generic "unimplemented" refusal.
describe('buffer.File', () => {
  it('is the platform\'s File class, both named and on the default export', async () => {
    const buffer = await freshBufferModule()

    expect(buffer.File).toBe(globalThis.File)
    expect(buffer.default.File).toBe(globalThis.File)
  })
})
