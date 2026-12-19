// The page's `stream` as a page build carries it: bundled with the shim's esbuild plugin for a browser and run where
// there is no Node. The package's own `process` there is a stand-in whose `nextTick` waits for a timer; stream.ts points
// it at the page's `process.nextTick`, so a stream runs on the page's microtask queue and starts no timer of its own.

import { runInNewContext } from 'node:vm'
import esbuild from 'esbuild'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

async function bundled (entry: string): Promise<string> {
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'page-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  return built.outputFiles[0]?.text ?? ''
}

/** A page-like global: no Node `process`, a `process.nextTick` of its own that counts its calls, and the platform's own streams. */
function pageGlobal (): { sandbox: Record<string, unknown>, ticks: { count: number }, timers: { count: number } } {
  const ticks = { count: 0 }
  const timers = { count: 0 }
  const sandbox: Record<string, unknown> = {
    console,
    queueMicrotask,
    setTimeout: (...args: Parameters<typeof setTimeout>) => { timers.count++; return setTimeout(...args) },
    clearTimeout,
    setImmediate,
    ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy, AbortController, AbortSignal,
    TextEncoder, TextDecoder, Uint8Array, Promise, Symbol, Error, TypeError, RangeError, Event, EventTarget,
    process: {
      env: {},
      version: 'v24.11.1',
      versions: { node: '24.11.1' },
      platform: 'linux',
      nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => { ticks.count++; queueMicrotask(() => { callback(...args) }) }
    }
  }
  sandbox.self = sandbox
  sandbox.globalThis = sandbox
  return { sandbox, ticks, timers }
}

describe('the page stream in a page bundle', () => {
  it('runs a pipeline on the page\'s nextTick, with no timer of the stream package\'s', async () => {
    const code = await bundled(`
      import { Readable, Writable, pipeline } from 'stream'
      const chunks = []
      const done = new Promise((resolve, reject) => {
        pipeline(Readable.from(['a', 'b', 'c']), new Writable({ objectMode: true, write (chunk, _encoding, callback) { chunks.push(chunk); callback() } }), (error) => { error ? reject(error) : resolve() })
      })
      globalThis.out = done.then(() => chunks)
    `)
    const { sandbox, ticks, timers } = pageGlobal()
    runInNewContext(code, sandbox)
    expect(await (sandbox.out as Promise<string[]>)).toEqual(['a', 'b', 'c'])
    expect(ticks.count).toBeGreaterThan(0)
    expect(timers.count).toBe(0)
  })

  it('has the additions of Node 24: duplexPair, the 64 KiB buffer, asyncDispose, fromWeb and toWeb', async () => {
    const code = await bundled(`
      import stream, { Readable, Writable, Duplex, duplexPair, getDefaultHighWaterMark } from 'stream'
      const [a, b] = duplexPair()
      b.on('data', () => {})
      a.write('x')
      const web = Readable.toWeb(Readable.from(['one', 'two'], { objectMode: true }))
      const back = Readable.fromWeb(web, { objectMode: true })
      const seen = []
      globalThis.out = (async () => {
        for await (const item of back) seen.push(item)
        return {
          pair: [a instanceof Duplex, b instanceof Duplex],
          mark: [getDefaultHighWaterMark(false), new Readable().readableHighWaterMark],
          dispose: [typeof Readable.prototype[Symbol.asyncDispose], typeof Writable.prototype[Symbol.asyncDispose]],
          seen,
          view: stream._isArrayBufferView(new Uint8Array(1)),
          promises: stream.promises === (await import('stream/promises')).default
        }
      })()
    `)
    const { sandbox } = pageGlobal()
    runInNewContext(code, sandbox)
    expect(await (sandbox.out as Promise<unknown>)).toEqual({
      pair: [true, true], mark: [65536, 65536], dispose: ['function', 'function'], seen: ['one', 'two'], view: true, promises: true
    })
  })
})
