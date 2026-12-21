// The page's `stream` as a page build carries it: bundled with the shim's esbuild plugin for a browser and run where
// there is no Node. The plugin resolves the `process/` the stream package asks for to the page's `process`, so a stream
// runs on the page's microtask queue, starts no timer of its own, and compares a pipe's destination with the page's
// `process.stdout`.

import * as nodeStream from 'node:stream'
import { runInNewContext } from 'node:vm'
import esbuild from 'esbuild'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

async function build (entry: string): Promise<esbuild.BuildResult & { outputFiles: esbuild.OutputFile[], metafile: esbuild.Metafile }> {
  return await esbuild.build({
    stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: 'page-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    metafile: true,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  }) as esbuild.BuildResult & { outputFiles: esbuild.OutputFile[], metafile: esbuild.Metafile }
}

async function bundled (entry: string): Promise<string> {
  return (await build(entry)).outputFiles[0]?.text ?? ''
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
    TextEncoder, TextDecoder, Uint8Array, Promise, Symbol, Error, TypeError, RangeError, Event, EventTarget, crypto: globalThis.crypto,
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
  sandbox.global = sandbox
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

  it('carries no copy of the npm `process` package: the package\'s `process/` is the page\'s process', async () => {
    const built = await build(`import { Readable } from 'stream'\nglobalThis.keep = Readable`)
    expect(Object.keys(built.metafile.inputs).filter((input) => /node_modules\/process\//.test(input))).toEqual([])
  })

  it('leaves an app\'s own `process/`, `string_decoder/` and `readable-stream` to the packages it asked for', async () => {
    const built = await build(`import a from 'process/'\nimport b from 'string_decoder/'\nimport c from 'readable-stream'\nglobalThis.keep = [a, b, c]`)
    const inputs = Object.keys(built.metafile.inputs)
    expect(inputs).toContain('node_modules/process/browser.js')
    expect(inputs.some((input) => /^node_modules\/string_decoder\/lib\//.test(input))).toBe(true)
    expect(inputs).toContain('node_modules/readable-stream/lib/ours/browser.js')
  })

  it('does not recurse when the app makes the npm `process` browser shim its global process', async () => {
    const code = await bundled(`
      import { Readable } from 'stream'
      import npmProcess from 'process/browser.js'
      globalThis.process = npmProcess
      globalThis.out = new Promise((resolve) => {
        try {
          const chunks = []
          const readable = new Readable({ read () {} })
          readable.on('data', (chunk) => { chunks.push(String(chunk)) })
          readable.on('end', () => { resolve({ chunks }) })
          readable.push('a')
          readable.push(null)
        } catch (error) {
          resolve({ threw: error.constructor.name + ': ' + error.message })
        }
      })
    `)
    const { sandbox } = pageGlobal()
    runInNewContext(code, sandbox)
    expect(await (sandbox.out as Promise<unknown>)).toEqual({ chunks: ['a'] })
  })

  it.each(['stdout', 'stderr'])('leaves the page\'s process.%s open when a readable is piped into it, as Node does', async (name) => {
    const code = await bundled(`
      import { Readable, Writable } from 'stream'
      const written = []
      const target = new Writable({ write (chunk, _encoding, callback) { written.push(String(chunk)); callback() } })
      process.${name} = target
      globalThis.out = new Promise((resolve) => {
        const source = Readable.from(['x\\n'])
        source.pipe(target)
        source.on('end', () => {
          setTimeout(() => {
            target.write('later\\n')
            resolve({ ended: target.writableEnded, written })
          }, 10)
        })
      })
    `)
    const { sandbox } = pageGlobal()
    runInNewContext(code, sandbox)
    expect(await (sandbox.out as Promise<unknown>)).toEqual({ ended: false, written: ['x\n', 'later\n'] })
  })

  describe('the streams of the crypto packages', () => {
    const CRYPTO_ENTRY = `
      import { Buffer } from 'buffer'
      import crypto from 'crypto'
      import { Readable, Writable, Transform, pipeline, finished } from 'stream'
      import { pipeline as pipelineAsync } from 'stream/promises'
      globalThis.Buffer = Buffer
      const collect = (out) => new Writable({ write (chunk, _encoding, callback) { out.push(chunk.toString('hex')); callback() } })
      const result = {}
      result.instances = {
        ripemd160: crypto.createHash('ripemd160') instanceof Transform,
        sha256: crypto.createHash('sha256') instanceof Transform,
        sign: crypto.createSign('sha256') instanceof Writable,
        verify: crypto.createVerify('sha256') instanceof Writable
      }
      globalThis.out = (async () => {
        result.events = {}
        for (const algorithm of ['ripemd160', 'sha256', 'md5']) {
          const events = (result.events[algorithm] = [])
          const hash = crypto.createHash(algorithm)
          for (const name of ['finish', 'end', 'close', 'error']) hash.on(name, () => { events.push(name) })
          hash.on('data', (chunk) => { events.push('data' + chunk.length) })
          hash.end('abc')
        }
        const signEvents = (result.events.sign = [])
        const signer = crypto.createSign('sha256')
        for (const name of ['finish', 'close', 'error']) signer.on(name, () => { signEvents.push(name) })
        signer.end('abc')
        await new Promise((resolve) => setTimeout(resolve, 20))
        result.pipeline = {}
        for (const algorithm of ['ripemd160', 'sha256']) {
          const digest = []
          await new Promise((resolve, reject) => { pipeline(Readable.from([Buffer.from('abc')]), crypto.createHash(algorithm), collect(digest), (error) => { error ? reject(error) : resolve() }) })
          const digestAsync = []
          await pipelineAsync(Readable.from([Buffer.from('abc')]), crypto.createHash(algorithm), collect(digestAsync))
          const hash = crypto.createHash(algorithm)
          const finishedWith = await new Promise((resolve) => { finished(hash, (error) => { resolve(error ? error.code : 'ok') }); hash.resume(); hash.end('x') })
          result.pipeline[algorithm] = { digest, digestAsync, finishedWith }
        }
        result.signPipeline = await new Promise((resolve) => { pipeline(Readable.from(['abc']), crypto.createSign('sha256'), (error) => { resolve(error ? error.code : 'ok') }) })
        const piped = crypto.createHash('ripemd160')
        const pipedOut = []
        Readable.from([Buffer.from('abc')]).pipe(piped).pipe(collect(pipedOut))
        await new Promise((resolve) => setTimeout(resolve, 20))
        result.pipe = pipedOut
        return result
      })()
    `

    it('are the page\'s own classes and work with pipe, pipeline and finished, as Node\'s do', async () => {
      const code = await bundled(CRYPTO_ENTRY)
      const { sandbox } = pageGlobal()
      runInNewContext(code, sandbox)
      const out = await (sandbox.out as Promise<{ events: Record<string, string[]> }>)
      const sorted = (events: Record<string, string[]>): Record<string, string[]> => Object.fromEntries(Object.entries(events).map(([name, list]) => [name, [...list].sort()]))
      // Node's, measured: `Hash` answers `instanceof Transform` and `Sign` `instanceof Writable`, and each ends with one 'close'.
      expect(out).toEqual({
        instances: { ripemd160: true, sha256: true, sign: true, verify: true },
        events: expect.anything(),
        pipeline: {
          ripemd160: { digest: ['8eb208f7e05d987a9b044a8e98c6b087f15a0bfc'], digestAsync: ['8eb208f7e05d987a9b044a8e98c6b087f15a0bfc'], finishedWith: 'ok' },
          sha256: { digest: ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'], digestAsync: ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'], finishedWith: 'ok' }
        },
        signPipeline: 'ok',
        pipe: ['8eb208f7e05d987a9b044a8e98c6b087f15a0bfc']
      })
      expect(sorted(out.events)).toEqual({
        ripemd160: ['close', 'data20', 'end', 'finish'],
        sha256: ['close', 'data32', 'end', 'finish'],
        md5: ['close', 'data16', 'end', 'finish'],
        sign: ['close', 'finish']
      })
    })

    it('leave one readable-stream in a bundle that holds crypto and stream', async () => {
      const built = await build(`import crypto from 'crypto'\nimport { Readable } from 'stream'\nglobalThis.keep = [crypto.createHash, crypto.createSign, Readable]`)
      const copies = new Set(Object.keys(built.metafile.inputs).map((input) => /^(.*node_modules\/readable-stream)\//.exec(input)?.[1]).filter((copy) => copy !== undefined))
      expect([...copies]).toEqual(['node_modules/readable-stream'])
    })
  })

  describe('string decoding, as the package asks the shim\'s string_decoder for it', () => {
    // One program, run on the page's Readable in a page bundle and on Node's: the names the decoder knows, a character and
    // a base64 group split across chunks, and the refusal of an unknown name.
    const PROGRAM = `async (Readable, encodings, chunks) => {
      const result = {}
      const collect = (readable, parts) => new Promise((resolve) => { readable.on('data', (part) => { parts.push(part) }); readable.on('end', resolve) })
      for (const encoding of encodings) {
        const readable = new Readable({ read () {} })
        readable.setEncoding(encoding)
        const parts = []
        const done = collect(readable, parts)
        for (const chunk of chunks) readable.push(Buffer.from(chunk))
        readable.push(null)
        await done
        result[encoding] = { parts, encoding: readable.readableEncoding }
      }
      const refusal = (make) => { try { make(); return 'no throw' } catch (error) { return { name: error.name, code: error.code, message: error.message } } }
      result.setEncodingUnknown = refusal(() => new Readable({ read () {} }).setEncoding('bogus'))
      result.optionUnknown = refusal(() => new Readable({ read () {}, encoding: 'bogus' }))
      const option = new Readable({ read () {}, encoding: 'base64url' })
      const optionParts = []
      const optionDone = collect(option, optionParts)
      option.push(Buffer.from([251, 255, 191])); option.push(null)
      await optionDone
      result.optionBase64url = optionParts
      return result
    }`

    /** The program on the page's stream and on Node's, as plain data. */
    async function both (encodings: string[], chunks: number[][]): Promise<{ onPage: Record<string, unknown>, onNode: Record<string, unknown> }> {
      const code = await bundled(`
        import { Buffer } from 'buffer'
        import { Readable } from 'stream'
        globalThis.Buffer = Buffer
        globalThis.out = (${PROGRAM})(Readable, ${JSON.stringify(encodings)}, ${JSON.stringify(chunks)})
      `)
      const { sandbox } = pageGlobal()
      runInNewContext(code, sandbox)
      return {
        onPage: JSON.parse(JSON.stringify(await (sandbox.out as Promise<unknown>))),
        onNode: JSON.parse(JSON.stringify(await (0, eval)(PROGRAM)(nodeStream.Readable, encodings, chunks)))
      }
    }

    it('answers setEncoding as Node does: base64url decodes, and an unknown name is ERR_UNKNOWN_ENCODING', async () => {
      const { onPage, onNode } = await both(['base64url', 'base64', 'hex', 'latin1', 'ascii', 'utf8'], [[251, 255], [191], [0xe2, 0x82], [0xac, 0x61]])
      expect(onNode.setEncodingUnknown).toEqual({ name: 'TypeError', code: 'ERR_UNKNOWN_ENCODING', message: 'Unknown encoding: bogus' })
      expect(onPage).toEqual(onNode)
    })

    it('differs from Node where the shim\'s string_decoder does: a byte order mark, the names ucs2 and binary, a dangling UTF-16 byte', async () => {
      const bom = await both(['utf8', 'utf16le'], [[0xef, 0xbb, 0xbf, 0x61]])
      expect((bom.onNode.utf8 as { parts: string[] }).parts).toEqual(['\ufeffa'])
      expect((bom.onPage.utf8 as { parts: string[] }).parts).toEqual(['a'])
      const names = await both(['ucs2', 'utf-16le', 'binary'], [[0x61, 0x00]])
      expect(['ucs2', 'utf-16le', 'binary'].map((name) => (names.onNode[name] as { encoding: string }).encoding)).toEqual(['utf16le', 'utf16le', 'latin1'])
      expect(['ucs2', 'utf-16le', 'binary'].map((name) => (names.onPage[name] as { encoding: string }).encoding)).toEqual(['ucs2', 'utf-16le', 'binary'])
      const odd = await both(['utf16le'], [[0x61, 0x00, 0x62]])
      expect((odd.onNode.utf16le as { parts: string[] }).parts).toEqual(['a'])
      expect((odd.onPage.utf16le as { parts: string[] }).parts).toEqual(['a', '\ufffd'])
    })

    it('carries one string_decoder: the shim\'s, not the npm package the stream package asks for', async () => {
      const built = await build(`import { Readable } from 'stream'\nglobalThis.keep = Readable`)
      expect(Object.keys(built.metafile.inputs).filter((input) => /node_modules\/(?:readable-stream\/node_modules\/)?string_decoder\//.test(input))).toEqual([])
    })
  })

  describe('byte arrays, as the stream package tells them apart', () => {
    // One program, run on the page's stream in a page bundle and on Node's: which values are a Uint8Array (by the typed
    // array's tag, so another realm's is one and an object that only inherits from Uint8Array.prototype is not), what a
    // non-view becomes in `_uint8ArrayToBuffer`, and what a Writable and a Readable do with another realm's array.
    const PROGRAM = `async (stream, Buffer, foreign) => {
      const cases = {
        uint8: new Uint8Array(2), buffer: Buffer.from('a'), foreign, subclass: new (class extends Uint8Array {})(2),
        inherits: Object.setPrototypeOf({}, Uint8Array.prototype), tagged: { [Symbol.toStringTag]: 'Uint8Array' },
        clamped: new Uint8ClampedArray(1), u16: new Uint16Array(1), view: new DataView(new ArrayBuffer(2)), array: [1], string: 'x', nothing: null, missing: undefined
      }
      const result = { isUint8Array: {}, toBuffer: {} }
      for (const [name, value] of Object.entries(cases)) result.isUint8Array[name] = stream._isUint8Array(value)
      const conversions = {
        string: 'x', number: 5, object: {}, null: null, undefined: undefined, uint8: new Uint8Array([1, 2, 3]), foreign, array: [1, 2], uint16: new Uint16Array([1, 2]),
        window: { buffer: new ArrayBuffer(8), byteOffset: 2, byteLength: 3 }, size: { buffer: 3 }
      }
      for (const [name, value] of Object.entries(conversions)) {
        try {
          const converted = stream._uint8ArrayToBuffer(value)
          result.toBuffer[name] = { isBuffer: Buffer.isBuffer(converted), hex: Buffer.from(converted).toString('hex') }
        } catch (error) { result.toBuffer[name] = { threw: error.name } }
      }
      const shared = new Uint8Array([1, 2, 3])
      stream._uint8ArrayToBuffer(shared)[0] = 9
      result.sharesMemory = shared[0]
      const written = []
      const writable = new stream.Writable({ write (chunk, encoding, callback) { written.push({ isBuffer: Buffer.isBuffer(chunk), hex: Buffer.from(chunk).toString('hex'), encoding }); callback() } })
      writable.write(foreign)
      result.written = written
      const refusal = (make) => { try { make(); return 'no throw' } catch (error) { return error.code } }
      result.refused = refusal(() => writable.write(cases.inherits))
      const read = []
      const readable = new stream.Readable({ read () {} })
      readable.on('data', (chunk) => { read.push({ isBuffer: Buffer.isBuffer(chunk), hex: Buffer.from(chunk).toString('hex') }) })
      readable.push(foreign)
      readable.push(null)
      await new Promise((resolve) => { readable.on('end', resolve) })
      result.read = read
      return result
    }`

    it('are told by the typed array\'s tag and converted as Node does, another realm\'s array included', async () => {
      const foreign = runInNewContext('new Uint8Array([104, 105])')
      const code = await bundled(`
        import { Buffer } from 'buffer'
        import stream from 'stream'
        globalThis.Buffer = Buffer
        globalThis.out = (${PROGRAM})(stream, Buffer, globalThis.foreignU8)
      `)
      const { sandbox } = pageGlobal()
      sandbox.foreignU8 = foreign
      runInNewContext(code, sandbox)
      const onPage = JSON.parse(JSON.stringify(await (sandbox.out as Promise<unknown>)))
      const onNode = JSON.parse(JSON.stringify(await (0, eval)(PROGRAM)(nodeStream, Buffer, foreign)))
      expect(onNode.isUint8Array).toMatchObject({ foreign: true, inherits: false, tagged: false })
      expect(onNode.written).toEqual([{ isBuffer: true, hex: '6869', encoding: 'buffer' }])
      expect(onPage).toEqual(onNode)
    })
  })
})
