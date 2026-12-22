// The streams of the page's `zlib` (the gzip and deflate families are browserify-zlib on the page's `stream`, Brotli and Zstd
// are the shim's own classes), bundled with the shim's esbuild plugin and run where there is no Node, beside Node's own:
// each emits the events Node does, in Node's order, and one 'close'. The stream package destroys a stream that has ended,
// so a 'close' of the zlib package's own made two.

import * as nodeBuffer from 'node:buffer'
import * as nodeStream from 'node:stream'
import nodeZlib from 'node:zlib'
import { runInNewContext } from 'node:vm'
import esbuild from 'esbuild'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const GZIP = ['createGzip', 'createGunzip', 'createDeflate', 'createInflate', 'createDeflateRaw', 'createInflateRaw', 'createUnzip'] as const
const MODERN = ['createBrotliCompress', 'createBrotliDecompress', 'createZstdCompress', 'createZstdDecompress'] as const
const scenario = (makers: readonly string[]): string => `
  const { Readable, Writable, pipeline } = stream
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  // Until the stream's 'close' (a slow runner can take past a fixed wait), then the old 30 ms more, so a second 'close' still shows; at most 2 s.
  const closed = (s) => new Promise((resolve) => { if (s.closed) { setTimeout(resolve, 30); return } const cap = setTimeout(resolve, 2000); s.once('close', () => { clearTimeout(cap); setTimeout(resolve, 30) }) })
  const SYNC = { createGunzip: 'gzipSync', createInflate: 'deflateSync', createInflateRaw: 'deflateRawSync', createUnzip: 'gzipSync', createBrotliDecompress: 'brotliCompressSync', createZstdDecompress: 'zstdCompressSync' }
  const input = (make) => SYNC[make] === undefined ? Buffer.from('abc') : zlib[SYNC[make]](Buffer.from('abc'))
  const garbage = (make) => Buffer.concat([input(make), Buffer.from('garbage')])
  const out = {}
  for (const make of ${JSON.stringify(makers)}) {
    const ops = {
      end: async (s) => { s.resume(); s.end(input(make)); await closed(s) },
      destroy: async (s) => { s.destroy(); await closed(s) },
      destroyAfterEnd: async (s) => { s.resume(); s.end(input(make)); await closed(s); s.destroy(); await wait(10) },
      close: async (s) => { s.close(); await closed(s) },
      closeCallback: async (s, log) => { s.close(() => { log.push('callback') }); await closed(s) },
      closeAfterEnd: async (s, log) => { s.resume(); s.end(input(make)); await closed(s); s.close(() => { log.push('callback') }); await wait(10) },
      pipeline: async (s, log) => {
        await new Promise((resolve) => {
          pipeline(Readable.from([input(make)]), s, new Writable({ write (chunk, encoding, callback) { callback() } }), (error) => { log.push(error ? 'pipeline-error' : 'pipeline-callback'); resolve() })
        })
        await wait(20)
      }
    }
    out[make] = {}
    const withOptions = { rejectGarbage: { rejectGarbageAfterEnd: true } }
    const extra = { rejectGarbage: async (s) => { s.resume(); s.end(garbage(make)); await wait(60) } }
    if (/Decompress$/.test(make)) Object.assign(ops, extra)
    if (/Decompress$/.test(make) && /Brotli|Zstd/.test(make)) ops.garbageIgnored = async (s) => { s.resume(); s.end(garbage(make)); await wait(60) }
    for (const [name, run] of Object.entries(ops)) {
      const log = []
      const s = zlib[make](withOptions[name])
      for (const event of ['finish', 'end', 'close', 'error']) s.on(event, () => { log.push(event) })
      await run(s, log)
      out[make][name] = { events: log.join(' '), destroyed: s.destroyed, closed: s.closed, engineClosed: s._closed }
    }
  }
  return out
`

const SCENARIO_GZIP = scenario(GZIP)
const SCENARIO_MODERN = scenario(MODERN)

type Observed = Record<string, Record<string, { events: string, destroyed: boolean, closed: boolean, engineClosed: boolean }>>

async function inNode (source: string): Promise<Observed> {
  const run = new Function('zlib', 'stream', 'Buffer', 'setTimeout', `return (async () => {${source}})()`) as (...args: unknown[]) => Promise<Observed>
  return await run(nodeZlib, nodeStream, nodeBuffer.Buffer, setTimeout)
}

async function onPage (source: string): Promise<Observed> {
  const built = await esbuild.build({
    stdin: {
      contents: `import zlib from 'zlib'\nimport * as stream from 'stream'\nimport { Buffer } from 'buffer'\nglobalThis.out = (async () => {${source}})()`,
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
    console, queueMicrotask, setTimeout, clearTimeout, setImmediate, Uint8Array, Promise, Symbol, Error, TypeError, RangeError, TextEncoder, TextDecoder, atob, btoa, WebAssembly, structuredClone, performance, DOMException, Blob, MessageChannel,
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

describe('the streams of a page bundle, beside Node', () => {
  it('gzip and deflate: the events of end, destroy, close, close(callback) and pipeline come in Node\'s order, with one close', async () => {
    const [node, page] = [await inNode(SCENARIO_GZIP), await onPage(SCENARIO_GZIP)]
    // The sanity of the measurement itself: Node's order for a stream that ends.
    expect(node.createGunzip?.end?.events).toBe('finish end close')
    expect(node.createGzip?.end?.events).toBe('finish end close')
    for (const make of GZIP) {
      for (const operation of Object.keys(node[make] ?? {})) {
        expect({ make, operation, ...page[make]?.[operation] }, `${make} ${operation}`).toEqual({ make, operation, ...node[make]?.[operation] })
      }
    }
    expect(page.createGunzip?.end).toEqual({ events: 'finish end close', destroyed: true, closed: true, engineClosed: true })
    expect(page.createGzip?.closeAfterEnd?.events).toBe('finish end close callback')
  }, 60_000)

  it('Brotli and Zstd: the same operations, and rejectGarbageAfterEnd, come in Node\'s order', async () => {
    const [node, page] = [await inNode(SCENARIO_MODERN), await onPage(SCENARIO_MODERN)]
    expect(node.createBrotliDecompress?.rejectGarbage?.events).toBe('error close')
    expect(node.createZstdDecompress?.rejectGarbage?.events).toBe('error close')
    expect(node.createBrotliDecompress?.garbageIgnored?.events).toBe('end finish close')
    for (const make of MODERN) {
      for (const operation of Object.keys(node[make] ?? {})) {
        const [seenNode, seenPage] = [node[make]?.[operation], page[make]?.[operation]]
        // `_closed` is a getter of the zlib classes alone; the events and the flags are what Node's answer is compared by.
        expect({ make, operation, events: seenPage?.events, destroyed: seenPage?.destroyed, closed: seenPage?.closed }, `${make} ${operation}`).toEqual({ make, operation, events: seenNode?.events, destroyed: seenNode?.destroyed, closed: seenNode?.closed })
      }
    }
  }, 120_000)
})
