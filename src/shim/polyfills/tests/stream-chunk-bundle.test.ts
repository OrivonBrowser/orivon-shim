// What a page bundle, built by the shim's own esbuild plugin and run as a <script> would be, does with a chunk a stream
// refuses, with a view of an ArrayBuffer, with the callback of a write, and with `util.promisify` of a timer function: the
// same answers as Node's, plain and minified (as the Worker runtime is). The unit tests run the polyfills unbundled and
// cannot see a bundler renaming a binding, or leaving out a module whose load registers what another reads.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import nodeStream from 'node:stream'
import nodeTimers from 'node:timers'
import nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const GLOBALS = fileURLToPath(new URL('../../globals.ts', import.meta.url))
const RESULT = '__orivonStreamChunkBundle'

/** The scenario, as one function of the modules it uses, so the bundle and Node run the same text. */
const SCENARIO = `async (stream, util, timers, setTimeout, setImmediate, Buffer) => {
  const wrote = (make) => { try { return ['returned', make()] } catch (error) { return ['threw', [error.constructor.name, error.name, error.code, error.message]] } }
  const settle = () => new Promise((resolve) => globalThis.setTimeout(resolve, 5))
  const result = {}
  result.refused = wrote(() => new stream.Writable().write(5))
  result.refusedEnd = wrote(() => { const w = new stream.Writable({ write (c, e, done) { done() } }); w.on('error', () => {}); w.end({ a: 1 }); return 'ended' })
  const seen = []
  const w = new stream.Writable({ write (chunk, encoding, done) { seen.push([Buffer.isBuffer(chunk), Array.from(chunk), encoding]); done() } })
  w.write(new Uint16Array([1, 2]))
  w.write(new DataView(new ArrayBuffer(2)))
  w.write(new Uint8Array([9]))
  result.views = seen
  const calls = []
  const c = new stream.Writable({ write (chunk, encoding, done) { done() } })
  c.write('a', (...args) => calls.push(['write', args]))
  c.write('b', 'utf8', (...args) => calls.push(['write with an encoding', args]))
  c.end((...args) => calls.push(['end', args]))
  const errors = []
  const r = new stream.Readable({ read () {} })
  r.on('error', (error) => errors.push([error.constructor.name, error.code, error.message]))
  const pushed = r.push(5)
  const pass = new stream.PassThrough()
  pass.on('error', (error) => errors.push([error.constructor.name, error.code, error.message]))
  const unshifted = pass.unshift(Symbol('s'))
  const viewed = new stream.Readable({ read () {} })
  const data = []
  viewed.on('data', (chunk) => data.push([Buffer.isBuffer(chunk), Array.from(chunk)]))
  viewed.push(new Uint16Array([3, 4]))
  await settle()
  result.callbacks = calls
  result.push = [pushed, unshifted, errors, data]
  const sleep = util.promisify(setTimeout)
  const immediate = util.promisify(setImmediate)
  result.promisified = [await sleep(1, 'v'), await immediate('w'), sleep === timers.promises.setTimeout, immediate === timers.promises.setImmediate]
  const viaModule = util.promisify(timers.setTimeout)
  result.promisifiedModule = [await viaModule(1, 'm'), await util.promisify(timers.setImmediate)('n'), viaModule === timers.promises.setTimeout]
  result.symbol = [typeof Object.getOwnPropertyDescriptor(setTimeout, util.promisify.custom)?.get, Object.getOwnPropertyDescriptor(setTimeout, util.promisify.custom)?.enumerable, Object.getOwnPropertyDescriptor(setTimeout, util.promisify.custom)?.configurable, Object.getOwnPropertyDescriptor(timers.setImmediate, util.promisify.custom)?.enumerable]
  return result
}`

async function bundledResult (minify: boolean): Promise<unknown> {
  const built = await esbuild.build({
    stdin: {
      contents: `
        import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from ${JSON.stringify(GLOBALS)}
        import stream from 'stream'
        import util from 'util'
        import timers from 'timers'
        import { Buffer } from 'buffer'
        const target = {}
        installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
        globalThis.${RESULT} = (${SCENARIO})(stream, util, timers, target.setTimeout, target.setImmediate, Buffer)
      `,
      resolveDir: REPO_ROOT,
      sourcefile: 'stream-chunk-bundle-entry.js',
      loader: 'js'
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    minify,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const text = built.outputFiles[0]?.text
  if (text === undefined) throw new Error('esbuild wrote nothing for the chunk entry')
  // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
  new Function(text)()
  const reached = (globalThis as unknown as Record<string, Promise<unknown> | undefined>)[RESULT]
  if (reached === undefined) throw new Error('the bundle did not run to its end')
  return JSON.parse(JSON.stringify(await reached))
}

describe('chunks and timers in a page bundle, beside Node', () => {
  it.each([['plain', false], ['minified', true]])('answer as Node does (%s)', async (_label, minify) => {
    const onNode = JSON.parse(JSON.stringify(await (0, eval)(SCENARIO)(nodeStream, nodeUtil, nodeTimers, setTimeout, setImmediate, Buffer))) as Record<string, unknown>
    expect(onNode.refused).toEqual(['threw', ['TypeError', 'TypeError', 'ERR_INVALID_ARG_TYPE', 'The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (5)']])
    expect(await bundledResult(minify)).toEqual(onNode)
  }, 60_000)
})
