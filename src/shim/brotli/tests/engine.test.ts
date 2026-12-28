// The embedded Brotli engine: what it was built from, that the file is the build the script made, how it starts
// (synchronously where the platform allows, asynchronously where it does not), and that a stream frees its instance.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import nodeZlib from 'node:zlib'
import { inflateRaw } from 'pako'
import { describe, expect, it } from 'vitest'
import * as shim from '../../polyfills/zlib.js'
import shimDefault from '../../polyfills/zlib.js'
import { BROTLI_ENGINE, BROTLI_ENGINE_DEFLATED_BASE64 } from '../engine.generated.js'
import { brotliEngineNow, forgetBrotliEngine, loadBrotliEngine, refuseSynchronousStart, Scratch } from '../engine.js'

const SCRIPT = fileURLToPath(new URL('../../../../scripts/build-brotli-engine.mjs', import.meta.url))
const GENERATED = fileURLToPath(new URL('../engine.generated.ts', import.meta.url))
const LICENCE = fileURLToPath(new URL('../LICENSE-brotli.txt', import.meta.url))

interface BuildScript {
  BROTLI_VERSION: string
  BROTLI_COMMIT: string
  BROTLI_SOURCE_DIGEST: string
  EXPORTS: string[]
  ALLOWED_IMPORTS: string[]
  buildBrotliEngine: (paths: { wasiSdk: string, brotliSrc: string }) => { wasm: Uint8Array, description: typeof BROTLI_ENGINE }
  generatedSource: (wasm: Uint8Array, description: typeof BROTLI_ENGINE) => string
  assertModuleSurface: (wasm: Uint8Array) => Promise<void>
}

const script = await import(pathToFileURL(SCRIPT).href) as BuildScript

function embedded (): Uint8Array {
  const text = atob(BROTLI_ENGINE_DEFLATED_BASE64)
  const deflated = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) deflated[i] = text.charCodeAt(i)
  return inflateRaw(deflated)
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

describe('the embedded module', () => {
  it('is the module that was recorded: its size and SHA-256', () => {
    const wasm = embedded()
    expect(wasm.length).toBe(BROTLI_ENGINE.wasmBytes)
    expect(sha256(wasm)).toBe(BROTLI_ENGINE.wasmSha256)
  })

  it('was built from the release the script is pinned to', () => {
    expect(BROTLI_ENGINE.version).toBe(script.BROTLI_VERSION)
    expect(BROTLI_ENGINE.sourceCommit).toBe(script.BROTLI_COMMIT)
    expect(BROTLI_ENGINE.sourceDigest).toBe(script.BROTLI_SOURCE_DIGEST)
  })

  it('is the library version Node embeds', () => {
    expect(BROTLI_ENGINE.version).toBe(process.versions.brotli)
  })

  it('imports only what the shim supplies and exports what it calls', async () => {
    await script.assertModuleSurface(embedded())
    const module = await WebAssembly.compile(embedded() as Uint8Array<ArrayBuffer>)
    expect(WebAssembly.Module.imports(module).map((entry) => `${entry.module}.${entry.name}`).sort()).toEqual([...script.ALLOWED_IMPORTS].sort())
    const exported = WebAssembly.Module.exports(module).map((entry) => entry.name)
    for (const name of script.EXPORTS) expect(exported).toContain(name)
  })

  it('names no path of the machine that built it', () => {
    const text = Buffer.from(embedded()).toString('latin1')
    expect(text).not.toMatch(/\/home\/|\/Users\/|[A-Z]:\\\\/)
  })

  it('answers the library version it was built from', () => {
    const engine = brotliEngineNow()
    expect(engine).toBeDefined()
    const exports = engine!.exports as unknown as { BrotliEncoderVersion: () => number, BrotliDecoderVersion: () => number }
    // major << 24 | minor << 12 | patch
    expect(exports.BrotliEncoderVersion()).toBe(0x01001000)
    expect(exports.BrotliDecoderVersion()).toBe(0x01001000)
  })

  it('ships the library\'s licence beside the generated file, and the file says so', () => {
    const licence = readFileSync(LICENCE, 'utf8')
    expect(licence).toContain('Copyright (c) 2009, 2010, 2013-2016 by the Brotli Authors.')
    expect(licence).toContain('Permission is hereby granted, free of charge')
    expect(readFileSync(GENERATED, 'utf8')).toContain('LICENSE-brotli.txt')
  })

  it('carries the library\'s MIT notice as a legal comment, which every bundle that holds the module keeps', () => {
    // esbuild drops a `//` comment and keeps a `/*!` one.
    const source = readFileSync(GENERATED, 'utf8')
    expect(source.startsWith('/*!')).toBe(true)
    for (const line of readFileSync(LICENCE, 'utf8').trim().split('\n')) expect(source).toContain(` * ${line}`.trimEnd())
  })

  it('is what the build script\'s template renders for the module the file holds', () => {
    // The part of the file that is not the base64 text: the notice and the description, so a change to the template that the file did not follow is found without the toolchain.
    const render = script.generatedSource(embedded(), BROTLI_ENGINE)
    const head = (text: string): string => text.slice(0, text.indexOf('export const BROTLI_ENGINE_DEFLATED_BASE64'))
    expect(head(readFileSync(GENERATED, 'utf8'))).toBe(head(render))
  })
})

describe('the build script', () => {
  const wasiSdk = process.env.WASI_SDK_PATH
  const brotliSrc = process.env.BROTLI_SRC
  const canBuild = wasiSdk !== undefined && brotliSrc !== undefined && existsSync(brotliSrc)

  it.skipIf(!canBuild)('rebuilds the module the file holds (ORIVON_WRITE_BROTLI_ENGINE=1 rewrites the file); needs WASI_SDK_PATH and BROTLI_SRC', () => {
    const { wasm, description } = script.buildBrotliEngine({ wasiSdk: wasiSdk as string, brotliSrc: brotliSrc as string })
    const fresh = script.generatedSource(wasm, description)
    if (process.env.ORIVON_WRITE_BROTLI_ENGINE === '1') writeFileSync(GENERATED, fresh)
    // A different compiler writes different bytes for the same sources, so only the compiler that made the file is held to it.
    if (description.compiler === BROTLI_ENGINE.compiler) {
      expect(readFileSync(GENERATED, 'utf8'), 'stale: rerun with ORIVON_WRITE_BROTLI_ENGINE=1').toBe(fresh)
    }
  }, 120_000)
})

describe('the engine starts where the platform does not compile it synchronously', () => {
  const input = Buffer.from('a stream of the engine that starts late. '.repeat(50))
  const bytes = nodeZlib.brotliCompressSync(input)

  it('callback forms and streams wait for it, the synchronous forms refuse by name until it is loaded, then work', async () => {
    forgetBrotliEngine()
    refuseSynchronousStart(true)
    expect(brotliEngineNow()).toBeUndefined()

    let refusal: (Error & { api?: string, reason?: string }) | undefined
    try { shim.brotliCompressSync(input) } catch (error) { refusal = error as Error }
    expect(refusal?.name).toBe('OrivonShimError')
    expect(refusal?.api).toBe('zlib.brotliCompressSync')
    expect(refusal?.reason).toBe('not-built')
    expect(refusal?.message).toContain('first asynchronous use')
    let refusalOut: (Error & { api?: string }) | undefined
    try { shim.brotliDecompressSync(bytes) } catch (error) { refusalOut = error as Error }
    expect(refusalOut?.api).toBe('zlib.brotliDecompressSync')
    // The stream the refusal came from is closed: nothing is left running.
    expect(brotliEngineNow()).toBeUndefined()

    const compressed = await new Promise<Buffer>((resolve, reject) => shim.brotliCompress(input, {}, (error: Error | null, result: Buffer) => error === null ? resolve(result) : reject(error)))
    expect(compressed.toString('hex')).toBe(bytes.toString('hex'))
    expect(brotliEngineNow()).toBeDefined()

    const decompressed = shim.brotliDecompressSync(bytes) as Buffer
    expect(decompressed.toString()).toBe(input.toString())
    expect((shim.brotliCompressSync(input) as Buffer).toString('hex')).toBe(bytes.toString('hex'))
  })

  it('a stream made before the engine is there compresses and decompresses, in pieces', async () => {
    forgetBrotliEngine()
    refuseSynchronousStart(true)
    const compressor = (shimDefault as unknown as typeof nodeZlib).createBrotliCompress({ chunkSize: 128 })
    const out: Buffer[] = []
    compressor.on('data', (chunk: Buffer) => out.push(chunk))
    const done = new Promise<void>((resolve, reject) => { compressor.on('end', resolve); compressor.on('error', reject) })
    compressor.write(input.subarray(0, 700))
    compressor.write(input.subarray(700))
    compressor.end()
    await done
    expect(Buffer.concat(out).toString('hex')).toBe(bytes.toString('hex'))
  })

  it('a parameter the library refuses throws from the constructor when the engine starts late, as Node\'s constructor throws', () => {
    forgetBrotliEngine()
    refuseSynchronousStart(true)
    const ours = shimDefault as unknown as typeof nodeZlib
    const thrown = (make: () => unknown): string => {
      try { make(); return 'no throw' } catch (error) { return `${(error as Error).name} ${String((error as { code?: unknown }).code)} ${(error as Error).message}` }
    }
    expect(thrown(() => new ours.BrotliDecompress({ params: { 2: 1 } }))).toBe('Error ERR_ZLIB_INITIALIZATION_FAILED Initialization failed')
    // Every parameter of both codecs, a refused value and a taken one, as Node answers it.
    const values = [0, 1, 2, 5, 99, 2 ** 31 - 1, 2 ** 32 - 2]
    const answers: string[] = []
    const theirsAnswers: string[] = []
    for (let key = 0; key <= 8; key++) {
      for (const value of values) {
        for (const [make, makeNode] of [
          [(p: Record<number, number>) => new ours.BrotliCompress({ params: p }), (p: Record<number, number>) => new nodeZlib.BrotliCompress({ params: p })],
          [(p: Record<number, number>) => new ours.BrotliDecompress({ params: p }), (p: Record<number, number>) => new nodeZlib.BrotliDecompress({ params: p })]
        ] as const) {
          answers.push(`${String(key)}=${String(value)} ${thrown(() => { make({ [key]: value }).close() })}`)
          theirsAnswers.push(`${String(key)}=${String(value)} ${thrown(() => { makeNode({ [key]: value }).close() })}`)
        }
      }
    }
    expect(answers).toEqual(theirsAnswers)
    expect(answers.some((answer) => answer.includes('ERR_ZLIB_INITIALIZATION_FAILED'))).toBe(true)
    expect(answers.some((answer) => answer.endsWith('no throw'))).toBe(true)
    forgetBrotliEngine()
  })

  it('loadBrotliEngine() is the same engine for every caller and again after it has started', async () => {
    forgetBrotliEngine()
    refuseSynchronousStart(true)
    const [first, second] = await Promise.all([loadBrotliEngine(), loadBrotliEngine()])
    expect(first).toBe(second)
    expect(await loadBrotliEngine()).toBe(first)
    expect(brotliEngineNow()).toBe(first)
    forgetBrotliEngine()
  })
})

describe('instances are freed', () => {
  it('closing streams, one after another, does not grow the engine\'s memory', () => {
    forgetBrotliEngine()
    const engine = brotliEngineNow()!
    const make = (): void => {
      const stream = new (shimDefault as unknown as typeof nodeZlib).BrotliCompress()
      stream.close()
      const reader = new (shimDefault as unknown as typeof nodeZlib).BrotliDecompress()
      reader.close()
    }
    for (let i = 0; i < 3; i++) make()
    const settled = engine.exports.memory.buffer.byteLength
    for (let i = 0; i < 60; i++) make()
    expect(engine.exports.memory.buffer.byteLength).toBe(settled)
  })

  it('a one-shot call that throws on its options frees the instance it made', () => {
    const engine = brotliEngineNow()!
    for (let i = 0; i < 3; i++) { try { shim.brotliCompressSync(Buffer.alloc(0), { chunkSize: 1 }) } catch { /* the refusal is the point */ } }
    const settled = engine.exports.memory.buffer.byteLength
    for (let i = 0; i < 60; i++) { try { shim.brotliCompressSync(Buffer.alloc(0), { chunkSize: 1 }) } catch { /* the refusal is the point */ } }
    expect(engine.exports.memory.buffer.byteLength).toBe(settled)
  })
})

describe('an allocation the engine cannot satisfy', () => {
  const input = Buffer.from('a stream whose output region cannot be had. '.repeat(20))

  /** What `brotliCompress` answers, or `never` when it does not within a second. */
  async function compressed (): Promise<(Error & { code?: string }) | null | 'never'> {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('never'), 1000)
      shim.brotliCompress(input, (error: (Error & { code?: string }) | null) => { clearTimeout(timer); resolve(error) })
    })
  }

  async function refusingAllocation (run: () => Promise<void>): Promise<void> {
    const real = Scratch.prototype.ensure
    Scratch.prototype.ensure = function () { throw Object.assign(new RangeError('Array buffer allocation failed'), { code: 'ERR_MEMORY_ALLOCATION_FAILED' }) }
    try { await run() } finally { Scratch.prototype.ensure = real }
  }

  it('reaches the callback of an asynchronous call when the engine is there', async () => {
    forgetBrotliEngine()
    expect(brotliEngineNow()).toBeDefined()
    await refusingAllocation(async () => {
      const answer = await compressed()
      expect(answer).not.toBe('never')
      expect((answer as Error & { code?: string }).code).toBe('ERR_MEMORY_ALLOCATION_FAILED')
    })
    expect(Buffer.from(shim.brotliCompressSync(input) as Buffer).equals(nodeZlib.brotliCompressSync(input))).toBe(true)
  })

  it('reaches the callback of an asynchronous call when the engine loaded late, and nothing is left unhandled', async () => {
    forgetBrotliEngine()
    refuseSynchronousStart(true)
    await refusingAllocation(async () => {
      const answer = await compressed()
      expect(answer).not.toBe('never')
      expect((answer as Error & { code?: string }).code).toBe('ERR_MEMORY_ALLOCATION_FAILED')
    })
    forgetBrotliEngine()
  })
})

describe('an address in the upper half of the module\'s memory', () => {
  it('is kept as the unsigned number it is', () => {
    const exports = { malloc: () => -0x80000000, free: () => {} } as never
    expect(new Scratch(exports).ensure(8)).toBe(0x80000000)
  })
})
