// buffer.resolveObjectURL over a stand-in for the platform's synchronous XMLHttpRequest on a blob: URL. Node answers
// from a table of its own `blob:nodedata:` URLs; a page has none, so the shim reads the page's own `blob:` URLs
// through the one call that answers within the call. The stand-in behaves as the two contexts do: a Window refuses
// a binary response type to a synchronous request and reads the bytes as `x-user-defined` text, a Worker takes an
// `ArrayBuffer`.

import { resolveObjectURL as nodeResolveObjectURL } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import bufferModule, { resolveObjectURL } from '../buffer.js'

interface Entry { bytes: Uint8Array, type: string }
type Mode = 'window' | 'worker'

/** The `blob:` URLs the stand-in knows, and the URLs it was asked for. */
const store = new Map<string, Entry>()
const requested: string[] = []
let created = 0

function makeUrl (bytes: Uint8Array, type = ''): string {
  const url = `blob:https://app.example/${(++created).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  store.set(url, { bytes, type })
  return url
}

function installRequest (mode: Mode, status = 200): void {
  class FakeRequest {
    private target = ''
    private entry: Entry | undefined
    private binary = false
    status = 0
    open (_method: string, url: string, async?: boolean): void {
      if (async !== false) throw new Error('resolveObjectURL has to read synchronously')
      this.target = url
      requested.push(url)
    }

    set responseType (value: string) {
      if (mode === 'window') throw new DOMException('Synchronous requests must not set a response type', 'InvalidAccessError')
      this.binary = value === 'arraybuffer'
    }

    overrideMimeType (mime: string): void {
      if (mime !== 'text/plain; charset=x-user-defined') throw new Error(`unexpected MIME override ${mime}`)
    }

    send (): void {
      this.entry = store.get(this.target)
      // A synchronous request that fails throws a NetworkError.
      if (this.entry === undefined) throw new DOMException('A network error occurred', 'NetworkError')
      this.status = status
    }

    getResponseHeader (name: string): string | null {
      return name.toLowerCase() === 'content-type' && this.entry !== undefined && this.entry.type !== '' ? this.entry.type : null
    }

    get response (): ArrayBuffer | string {
      return this.binary ? this.entry!.bytes.slice().buffer : this.responseText
    }

    get responseText (): string {
      // x-user-defined: a byte above 0x7f is U+F700 plus the byte.
      return Array.from(this.entry!.bytes, (byte) => String.fromCharCode(byte < 0x80 ? byte : 0xf700 + byte)).join('')
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeRequest)
}

afterEach(() => {
  vi.unstubAllGlobals()
  store.clear()
  requested.length = 0
})

describe.each(['worker', 'window'] as const)('buffer.resolveObjectURL in a %s', (mode) => {
  it('answers a Blob of the bytes and the type the URL names, a new one on each call', async () => {
    installRequest(mode)
    const url = makeUrl(new TextEncoder().encode('hello'), 'text/plain;charset=utf-8')

    const blob = resolveObjectURL(url)
    expect(blob).toBeInstanceOf(Blob)
    expect(blob?.size).toBe(5)
    expect(blob?.type).toBe('text/plain;charset=utf-8')
    expect(await blob?.text()).toBe('hello')
    expect(resolveObjectURL(url)).not.toBe(blob)
  })

  it('keeps every byte value, the ones above 0x7f included', async () => {
    installRequest(mode)
    const all = Uint8Array.from({ length: 256 }, (_unused, index) => index)
    const blob = resolveObjectURL(makeUrl(all, 'application/octet-stream'))
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(all)
  })

  it('answers an empty Blob of no type for an empty one', () => {
    installRequest(mode)
    const blob = resolveObjectURL(makeUrl(new Uint8Array(0)))
    expect(blob?.size).toBe(0)
    expect(blob?.type).toBe('')
  })

  it('reads by the id alone, as Node does: a query or a fragment on the URL changes nothing', () => {
    installRequest(mode)
    const url = makeUrl(new Uint8Array([1, 2, 3]))
    expect(resolveObjectURL(`${url}#part`)?.size).toBe(3)
    expect(resolveObjectURL(`${url}?x=1`)?.size).toBe(3)
    expect(requested).toEqual([url, url])
  })

  it('answers undefined, as Node does for a URL it does not know', () => {
    installRequest(mode)
    const url = makeUrl(new Uint8Array([1]))
    store.delete(url)
    const unknown: unknown[] = [
      url, undefined, null, 5, {}, 'nope', '', 'https://app.example/page', 'blob:nodedata:nope', 'blob:nodedata:', 'blob:',
      'blob:https://other.example/00000001-0000-4000-8000-000000000000'
    ]
    for (const value of unknown) {
      expect(resolveObjectURL(value), String(value)).toBeUndefined()
      expect(nodeResolveObjectURL(value as string), String(value)).toBeUndefined()
    }
  })

  it('answers undefined for a response that is not a success', () => {
    installRequest(mode, 404)
    expect(resolveObjectURL(makeUrl(new Uint8Array([1])))).toBeUndefined()
  })

  it('coerces its argument the way Node does, before anything else', () => {
    installRequest(mode)
    const url = makeUrl(new Uint8Array([7]))
    expect(resolveObjectURL({ toString: () => url })?.size).toBe(1)
    expect(resolveObjectURL(new URL(url))?.size).toBe(1)
    expect(() => resolveObjectURL(Symbol('s'))).toThrowError(TypeError)
    expect(() => nodeResolveObjectURL(Symbol('s') as unknown as string)).toThrowError(TypeError)
    expect(() => resolveObjectURL({ toString () { throw new Error('boom') } })).toThrowError('boom')
  })
})

describe('buffer.resolveObjectURL where the platform cannot read a blob: URL', () => {
  it('answers undefined with no XMLHttpRequest at all, as a service worker has none', () => {
    vi.stubGlobal('XMLHttpRequest', undefined)
    expect(resolveObjectURL('blob:https://app.example/00000001-0000-4000-8000-000000000000')).toBeUndefined()
  })

  it('is the default export\'s resolveObjectURL, a function of Node\'s arity', () => {
    expect(bufferModule.resolveObjectURL).toBe(resolveObjectURL)
    expect(resolveObjectURL.length).toBe(nodeResolveObjectURL.length)
  })
})
