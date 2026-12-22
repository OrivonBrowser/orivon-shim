// `stream/web` is the page engine's own Web Streams: each of the 17 names is the global the engine has, so a stream built
// from the module and one built from the global are the same class, and the two classes of `instanceof` agree. An engine
// that lacks a name leaves a function that refuses by name when it is used, and the module still loads. The names are
// held to Node 24.11.1's own list; what the engine does differently from Node is measured in headless Chromium by
// the note on the `stream/web` row of support.json.

import * as nodeWeb from 'node:stream/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import web, * as webNamespace from '../stream-web-classes.js'

const NAMES = ['ByteLengthQueuingStrategy', 'CompressionStream', 'CountQueuingStrategy', 'DecompressionStream', 'ReadableByteStreamController', 'ReadableStream', 'ReadableStreamBYOBReader', 'ReadableStreamBYOBRequest', 'ReadableStreamDefaultController', 'ReadableStreamDefaultReader', 'TextDecoderStream', 'TextEncoderStream', 'TransformStream', 'TransformStreamDefaultController', 'WritableStream', 'WritableStreamDefaultController', 'WritableStreamDefaultWriter'] as const

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

describe('stream/web has the names Node has', () => {
  it('lists the 17 classes Node lists, as named exports and on the default object', () => {
    expect([...Object.keys(nodeWeb)].filter((name) => name !== 'default').sort()).toEqual([...NAMES])
    expect(Object.keys(web).sort()).toEqual([...NAMES])
    expect(Object.keys(webNamespace).filter((name) => name !== 'default').sort()).toEqual([...NAMES])
  })

  it('answers each name with the global of the engine it runs in', () => {
    for (const name of NAMES) {
      expect([name, (web as Record<string, unknown>)[name]]).toEqual([name, (globalThis as Record<string, unknown>)[name]])
      expect([name, (webNamespace as Record<string, unknown>)[name]]).toEqual([name, (globalThis as Record<string, unknown>)[name]])
    }
  })

  it('builds streams that are instances of the global classes, and moves data through them', async () => {
    const stream = new webNamespace.ReadableStream<string>({ start (controller) { controller.enqueue('a'); controller.close() } })
    expect(stream instanceof ReadableStream).toBe(true)
    const reader = stream.getReader()
    expect(await reader.read()).toEqual({ value: 'a', done: false })
    expect((await reader.read()).done).toBe(true)
    const pass = new webNamespace.TransformStream<string, string>({ transform (chunk, controller) { controller.enqueue(chunk.toUpperCase()) } })
    const writer = pass.writable.getWriter()
    void writer.write('b')
    expect((await pass.readable.getReader().read()).value).toBe('B')
  })
})

describe('stream/web in an engine that lacks a class', () => {
  it('still loads, and the missing name is a function that refuses by name when it is used', async () => {
    vi.stubGlobal('CompressionStream', undefined)
    vi.resetModules()
    const reloaded = await import('../stream-web-classes.js')
    expect(typeof reloaded.CompressionStream).toBe('function')
    const refused = (() => { try { return new (reloaded.CompressionStream as unknown as new (format: string) => unknown)('gzip') } catch (error) { return error } })()
    expect(refused).toMatchObject({ name: 'OrivonShimError', api: 'stream/web.CompressionStream' })
    // The names the engine has are untouched.
    expect(reloaded.ReadableStream).toBe(globalThis.ReadableStream)
  })
})
