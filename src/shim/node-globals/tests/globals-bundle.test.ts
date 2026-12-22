// What a bundle built through the plugin holds: the file of node-globals/ for the member a source file names, run here
// in a Node whose own members are taken away first, as a page lacks them.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const root = mkdtempSync(join(tmpdir(), 'orivon-node-globals-'))
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

/** Bundles `source` for a page and runs it in Node after `taken`, answering what it printed as JSON. */
async function run (name: string, source: string, taken: string): Promise<unknown> {
  const entry = join(root, `${name}.js`)
  writeFileSync(entry, source)
  const built = await esbuild.build({ entryPoints: [entry], bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  const script = join(root, `${name}.out.js`)
  writeFileSync(script, `globalThis.window = globalThis.self = globalThis;\n${taken}\n${built.outputFiles[0]!.text}`)
  return JSON.parse(execFileSync(process.execPath, [script], { encoding: 'utf8', timeout: 20_000 }))
}

describe('a bundle that names a global member the page lacks', () => {
  it('has ReadableStream.from', async () => {
    const answer = await run('from', `
      const out = []
      async function main () { for await (const v of ReadableStream.from([1, 2])) out.push(v); console.log(JSON.stringify(out)) }
      main()`, 'delete ReadableStream.from;')
    expect(answer).toEqual([1, 2])
  })

  it('takes brotli in CompressionStream and DecompressionStream of that file, and leaves the global classes', async () => {
    const answer = await run('brotli', `
      async function main () {
        const packed = new Response(new Blob(['brotli '.repeat(50)]).stream().pipeThrough(new CompressionStream('brotli')))
        const bytes = await packed.arrayBuffer()
        const back = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('brotli'))).text()
        console.log(JSON.stringify([bytes.byteLength < 60, back === 'brotli '.repeat(50), CompressionStream === globalThis.CompressionStream]))
      }
      main()`, `
      for (const name of ['CompressionStream', 'DecompressionStream']) {
        const Engine = globalThis[name]
        globalThis[name] = class extends Engine { constructor (format) { if (format === 'brotli') throw new TypeError('no such format'); super(format) } }
      }`)
    expect(answer).toEqual([true, true, false])
  })

  it('leaves a CompressionStream the file declares itself', async () => {
    const answer = await run('own', `
      class CompressionStream { constructor () { this.own = 'brotli' } }
      console.log(JSON.stringify(new CompressionStream().own))`, '')
    expect(answer).toBe('brotli')
  })

  it('promisifies the global setTimeout and setImmediate', async () => {
    const answer = await run('promisify', `
      const { promisify } = require('util')
      async function main () { console.log(JSON.stringify([await promisify(setTimeout)(5, 'late'), await promisify(setImmediate)('now')])) }
      main()`, `
      for (const name of ['setTimeout', 'setImmediate']) {
        const platform = globalThis[name]
        globalThis[name] = (callback, ...rest) => { if (typeof callback !== 'function') throw new TypeError('callback'); return platform(callback, ...rest) }
      }`)
    expect(answer).toEqual(['late', 'now'])
  })

  it('gives the page MessagePort the members of Node\'s', async () => {
    const answer = await run('ports', `
      const { port1, port2 } = new MessageChannel()
      port2.on('message', (value) => { console.log(JSON.stringify([value, typeof port2.ref, port2.hasRef()])); port1.close(); process.exit(0) })
      port1.postMessage('hi')`, `
      for (let proto = MessagePort.prototype; proto !== EventTarget.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const name of ['on', 'addListener', 'once', 'off', 'removeListener', 'removeAllListeners', 'emit', 'eventNames', 'listenerCount', 'setMaxListeners', 'getMaxListeners', 'ref', 'unref', 'hasRef']) delete proto[name]
      }`)
    expect(answer).toEqual(['hi', 'function', true])
  })

  it('has console.Console and performance.timerify', async () => {
    const answer = await run('others', `
      console.log(JSON.stringify([typeof console.Console, typeof performance.timerify]))`, `
      delete console.Console; delete Object.getPrototypeOf(performance).timerify`)
    expect(answer).toEqual(['function', 'function'])
  })
})
