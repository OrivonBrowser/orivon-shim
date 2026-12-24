// A Worker the app starts itself has none of Node's globals: nothing installed them there, as Orivon does in a tab.
// The page's build of a program that imports the shim's modules is run in a context that has only what a Worker has.

import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import esbuild from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const PROGRAM = String.raw`
import crypto from 'crypto'
import { Buffer } from 'buffer'
import { Readable } from 'stream'
import zlib from 'zlib'
import { EventEmitter, once } from 'events'
import util from 'util'

async function run () {
  const chunks = []
  for await (const chunk of Readable.from(['a', 'b'])) chunks.push(chunk)
  const emitter = new EventEmitter()
  const heard = once(emitter, 'x')
  setTimeout(() => emitter.emit('x', 1), 1)
  const packed = await util.promisify(zlib.deflate)(Buffer.from('zz'))
  return {
    hash: crypto.createHash('sha256').update('abc').digest('hex').slice(0, 16),
    random: crypto.randomBytes(8).length,
    pbkdf2: (await util.promisify(crypto.pbkdf2)('p', 's', 2, 8, 'sha256')).toString('hex'),
    dh: crypto.getDiffieHellman('modp2').generateKeys().length > 100,
    stream: chunks.join(''),
    zlib: zlib.inflateSync(packed).toString(),
    events: (await heard)[0],
    util: util.format('%s %o', 'x', 1),
    buffer: Buffer.from('hi').toString('base64url')
  }
}
self.done = run()
`

const dirs: string[] = []
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

async function bundled (source: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-bare-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'worker.mjs'), source)
  const built = await esbuild.build({
    entryPoints: [join(dir, 'worker.mjs')], bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
  })
  return built.outputFiles[0]?.text ?? ''
}

/** What a Worker of a page has, and nothing of Node's. */
function workerScope (): Record<string, unknown> {
  const scope: Record<string, unknown> = {
    crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance,
    console, URL, URLSearchParams, AbortController, AbortSignal, Event, EventTarget, structuredClone, atob, btoa, Blob, MessageChannel,
    ReadableStream, WritableStream, TransformStream
  }
  scope.self = createContext(scope)
  return scope
}

describe('a bundle in a Worker the app starts itself', () => {
  it('loads and works with no global of Node\'s installed', async () => {
    const scope = workerScope()
    runInContext(await bundled(PROGRAM), scope)
    expect(await (scope.done as Promise<unknown>)).toEqual({
      hash: 'ba7816bf8f01cfea', random: 8, pbkdf2: expect.stringMatching(/^[0-9a-f]{16}$/), dh: true, stream: 'ab', zlib: 'zz', events: 1, util: 'x 1', buffer: 'aGk'
    })
  }, 120_000)

  it('leaves the globals a realm already has as they are', async () => {
    const scope = workerScope()
    const own = { env: {}, nextTick: (run: () => void) => { queueMicrotask(run) } }
    scope.process = own
    runInContext(await bundled("import util from 'util'\nself.done = util.format('%s', 1)\n"), scope)
    expect(scope.process).toBe(own)
  }, 120_000)
})
