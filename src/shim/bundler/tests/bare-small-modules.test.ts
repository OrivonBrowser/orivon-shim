// A page that asks for one small module carries that module and not the whole of Node's globals. Where it runs in a
// Worker the app started itself, which was given none, the module still works, on the lite process
// (../../bare-process-lite.ts).

import { fileURLToPath } from 'node:url'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import esbuild from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const dirs: string[] = []
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

async function bundled (source: string, minify = false): Promise<{ text: string, inputs: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-small-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'entry.mjs'), source)
  const built = await esbuild.build({
    entryPoints: [join(dir, 'entry.mjs')], bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', minify, metafile: true,
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))]
  })
  return { text: built.outputFiles[0]?.text ?? '', inputs: Object.keys(built.metafile.inputs) }
}

/** What a Worker of a page has, and nothing of Node's; `said` is what it printed. */
function workerScope (said: string[]): Record<string, unknown> {
  const print = (...parts: unknown[]): void => { said.push(parts.map(String).join(' ')) }
  const scope: Record<string, unknown> = {
    crypto: globalThis.crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance,
    console: { log: print, warn: print, error: print }, URL, URLSearchParams, AbortController, AbortSignal, Event, EventTarget, structuredClone, atob, btoa, Blob, MessageChannel,
    ReadableStream, WritableStream, TransformStream, DOMException
  }
  scope.self = createContext(scope)
  return scope
}

/** Each module alone, with what it is asked and what it answers. */
const MODULES: ReadonlyArray<readonly [string, string, string, unknown]> = [
  ['path', "import path from 'path'", "[path.resolve('a'), path.relative('b', 'c'), path.win32.resolve('a'), path.matchesGlob('a/b.js', 'a/*.js')]", ['/orivon/app/a', '../c', '\\orivon\\app\\a', true]],
  ['url', "import url from 'url'", "[url.parse('http://a/b?c=1').query, url.pathToFileURL('d').href]", ['c=1', 'file:///orivon/app/d']],
  ['querystring', "import qs from 'querystring'", "[qs.stringify({ a: [1, 2] }), qs.parse('b=1').b]", ['a=1&a=2', '1']],
  ['events', "import { EventEmitter, once } from 'events'", "await (async () => { const e = new EventEmitter({ captureRejections: true }); e.setMaxListeners(1); e.on('x', () => {}); e.on('x', () => {}); const heard = once(e, 'y'); setTimeout(() => e.emit('y', 1), 1); const value = (await heard)[0]; let thrown; try { e.emit('error', new Error('boom')) } catch (error) { thrown = error.message } e.on('z', async () => { throw new Error('late') }); const caught = once(e, 'error'); e.emit('z'); return [value, thrown, (await caught.catch((error) => [error]))[0].message] })()", [1, 'boom', 'late']],
  ['string_decoder', "import { StringDecoder } from 'string_decoder'", "new StringDecoder('utf8').end(Uint8Array.of(0xc3, 0xa9))", 'é'],
  ['util', "import util from 'util'", "await (async () => { const old = util.deprecate(() => 2, 'old is old', 'DEP_X'); old(); const log = util.debuglog('mine'); log('no'); return [util.format('%s %o', 'x', 1), old(), util.inspect({ a: 1 }), util.styleText('red', 'r'), util.parseArgs({ args: ['--n'], options: { n: { type: 'boolean' } } }).values.n, await util.promisify(util.callbackify(async () => 3))()] })()", ['x 1', 2, '{ a: 1 }', 'r', true, 3]],
  ['assert', "import assert from 'assert'", "(() => { assert.deepStrictEqual({ a: [1] }, { a: [1] }); try { assert.strictEqual('abc', 'abd') } catch (error) { return error.code } })()", 'ERR_ASSERTION'],
  ['os', "import os from 'os'", "[os.platform(), os.EOL, os.homedir().length > 0, os.cpus().length > 0]", ['linux', '\n', true, true]],
  ['timers', "import { setImmediate, setTimeout as wait } from 'timers/promises'", 'await (async () => [await setImmediate(1), await wait(1, 2)])()', [1, 2]],
  ['punycode', "import punycode from 'punycode'", "punycode.toASCII('é.com')", 'xn--9ca.com']
]

describe.each(MODULES)('a bundle of %s alone', (_name, imported, asked, answer) => {
  it('carries no whole process, and answers in a Worker that was given no globals', async () => {
    const said: string[] = []
    const scope = workerScope(said)
    const built = await bundled(`${imported}\nself.done = (async () => (${asked}))()\n`)
    expect(built.inputs.filter((input) => /src\/shim\/(?:globals|bare-globals)\.ts$/.test(input))).toEqual([])
    runInContext(built.text, scope)
    expect(JSON.parse(JSON.stringify(await (scope.done as Promise<unknown>)))).toEqual(answer)
  }, 120_000)
})

describe('the size of a page that asks for path alone', () => {
  it('stays under 50 kB minified', async () => {
    expect((await bundled("import * as path from 'path'\nglobalThis.path = path\n", true)).text.length).toBeLessThan(50_000)
  }, 120_000)
})

describe('a bundle that needs the whole process', () => {
  it('has it in place of the lite one, whichever module ran first', async () => {
    const scope = workerScope([])
    runInContext((await bundled("import path from 'path'\nimport { Readable } from 'stream'\nself.done = [path.resolve('a'), typeof process.hrtime, typeof process.on('x', () => {}).listenerCount, process.listenerCount('x'), typeof Readable, typeof Buffer]\n")).text, scope)
    expect(JSON.parse(JSON.stringify(scope.done))).toEqual(['/orivon/app/a', 'function', 'function', 1, 'function', 'function'])
  }, 120_000)
})
