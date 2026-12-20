// The gzip and deflate streams of the page's `zlib` (browserify-zlib on the page's `stream`), bundled with the shim's esbuild
// plugin and run where there is no Node, beside Node's own: each emits the events Node does, in Node's order, and one
// 'close'. The stream package destroys a stream that has ended, so a 'close' of the zlib package's own made two.

import * as nodeBuffer from 'node:buffer'
import * as nodeStream from 'node:stream'
import nodeZlib from 'node:zlib'
import { runInNewContext } from 'node:vm'
import esbuild from 'esbuild'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const MAKERS = ['createGzip', 'createGunzip', 'createDeflate', 'createInflate', 'createDeflateRaw', 'createInflateRaw', 'createUnzip'] as const
const SCENARIO = `
  const { Readable, Writable, pipeline } = stream
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const SYNC = { createGzip: 'gzipSync', createGunzip: 'gzipSync', createDeflate: 'deflateSync', createInflate: 'deflateSync', createDeflateRaw: 'deflateRawSync', createInflateRaw: 'deflateRawSync', createUnzip: 'gzipSync' }
  const input = (make) => /^create(Gzip|Deflate|DeflateRaw)$/.test(make) ? Buffer.from('abc') : zlib[SYNC[make]](Buffer.from('abc'))
  const out = {}
  for (const make of ${JSON.stringify(MAKERS)}) {
    const ops = {
      end: async (s) => { s.resume(); s.end(input(make)); await wait(30) },
      destroy: async (s) => { s.destroy(); await wait(30) },
      destroyAfterEnd: async (s) => { s.resume(); s.end(input(make)); await wait(30); s.destroy(); await wait(10) },
      close: async (s) => { s.close(); await wait(30) },
      closeCallback: async (s, log) => { s.close(() => { log.push('callback') }); await wait(30) },
      closeAfterEnd: async (s, log) => { s.resume(); s.end(input(make)); await wait(30); s.close(() => { log.push('callback') }); await wait(10) },
      pipeline: async (s, log) => {
        await new Promise((resolve) => {
          pipeline(Readable.from([input(make)]), s, new Writable({ write (chunk, encoding, callback) { callback() } }), (error) => { log.push(error ? 'pipeline-error' : 'pipeline-callback'); resolve() })
        })
        await wait(20)
      }
    }
    out[make] = {}
    for (const [name, run] of Object.entries(ops)) {
      const log = []
      const s = zlib[make]()
      for (const event of ['finish', 'end', 'close', 'error']) s.on(event, () => { log.push(event) })
      await run(s, log)
      out[make][name] = { events: log.join(' '), destroyed: s.destroyed, closed: s.closed, engineClosed: s._closed }
    }
  }
  return out
`

type Observed = Record<string, Record<string, { events: string, destroyed: boolean, closed: boolean, engineClosed: boolean }>>

async function inNode (): Promise<Observed> {
  const run = new Function('zlib', 'stream', 'Buffer', 'setTimeout', `return (async () => {${SCENARIO}})()`) as (...args: unknown[]) => Promise<Observed>
  return await run(nodeZlib, nodeStream, nodeBuffer.Buffer, setTimeout)
}

async function onPage (): Promise<Observed> {
  const built = await esbuild.build({
    stdin: {
      contents: `import zlib from 'zlib'\nimport * as stream from 'stream'\nimport { Buffer } from 'buffer'\nglobalThis.out = (async () => {${SCENARIO}})()`,
      resolveDir: process.cwd(),
      sourcefile: 'page-entry.js',
      loader: 'js'
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const sandbox: Record<string, unknown> = {
    console, queueMicrotask, setTimeout, clearTimeout, setImmediate, Uint8Array, Promise, Symbol, Error, TypeError, RangeError, TextEncoder, TextDecoder,
    ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy, AbortController, AbortSignal, Event, EventTarget,
    crypto: globalThis.crypto,
    process: { env: {}, version: 'v24.11.1', versions: { node: '24.11.1' }, platform: 'linux', nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => { queueMicrotask(() => { callback(...args) }) } }
  }
  sandbox.self = sandbox
  sandbox.globalThis = sandbox
  sandbox.global = sandbox
  runInNewContext(built.outputFiles[0]?.text ?? '', sandbox)
  return await (sandbox.out as Promise<Observed>)
}

describe('the gzip and deflate streams of a page bundle, beside Node', () => {
  it('emit the events of end, destroy, close, close(callback) and pipeline in Node\'s order, and one close', async () => {
    const [node, page] = [await inNode(), await onPage()]
    // The sanity of the measurement itself: Node's order for a stream that ends.
    expect(node.createGunzip?.end?.events).toBe('finish end close')
    expect(node.createGzip?.end?.events).toBe('finish end close')
    for (const make of MAKERS) {
      for (const operation of Object.keys(node[make] ?? {})) {
        expect({ make, operation, ...page[make]?.[operation] }, `${make} ${operation}`).toEqual({ make, operation, ...node[make]?.[operation] })
      }
    }
    expect(page.createGunzip?.end).toEqual({ events: 'finish end close', destroyed: true, closed: true, engineClosed: true })
    expect(page.createGzip?.closeAfterEnd?.events).toBe('finish end close callback')
  }, 60_000)
})
