// When a tick runs, against the node here: the same cases run in a fresh Node and in a page bundle built by the
// plugin, with the shim's process, timers, emitters and streams.

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../bundler/esbuild-plugin.js'

// Each case is an async function that answers a string. They run from a promise reaction, as a program's code does after
// its first `await`.
const CASES = `
import { EventEmitter, once } from 'node:events'
import { Readable, PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
const lost = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 300, 'LOST'))])
const later = (ms = 20) => new Promise((r) => setTimeout(r, ms))
const inCallback = (schedule) => new Promise((done) => {
  const o = []
  schedule(() => {
    Promise.resolve().then(() => o.push('promise')).then(() => o.push('promise2'))
    process.nextTick(() => { o.push('tick'); Promise.resolve().then(() => o.push('in-tick-promise')); process.nextTick(() => o.push('tick-in-tick')) })
    o.push('sync')
    setTimeout(() => done(o.join()), 20)
  })
})
export const cases = {
  async 'an async factory emits on the next tick' () {
    const open = async () => { const e = new EventEmitter(); process.nextTick(() => e.emit('ready')); return e }
    await null
    return await lost(once(await open(), 'ready').then(() => 'heard'))
  },
  async 'the same three functions deep' () {
    const open = async () => { const e = new EventEmitter(); process.nextTick(() => e.emit('ready')); return e }
    const outer = async () => await open()
    const outermost = async () => outer()
    await null
    return await lost(once(await outermost(), 'ready').then(() => 'heard'))
  },
  async 'a stream destroyed with an error by an async factory' () {
    const open = async () => { const r = new Readable({ read () {} }); r.destroy(new Error('gone')); return r }
    await null
    const r = await open()
    return await lost(new Promise((res) => r.on('error', (e) => res('heard ' + e.message))))
  },
  async 'a stream ended by an async factory' () {
    const open = async () => { const p = new PassThrough(); p.end(); p.resume(); return p }
    await null
    const p = await open()
    return await lost(once(p, 'finish').then(() => 'heard'))
  },
  async 'from a promise reaction, the chained reactions come first' () {
    const o = []
    await null
    process.nextTick(() => o.push('tick'))
    Promise.resolve().then(() => o.push('p1')).then(() => o.push('p2'))
    await later()
    return o.join()
  },
  async 'in a setTimeout callback the tick comes first' () { return await inCallback((f) => setTimeout(f, 0)) },
  async 'in a setImmediate callback the tick comes first' () { return await inCallback((f) => setImmediate(f)) },
  async 'in an interval callback the tick comes first' () {
    let timer
    return await inCallback((f) => { timer = setInterval(() => { clearInterval(timer); f() }, 1) })
  },
  async 'a tick before an immediate' () {
    const o = []
    await null
    setImmediate(() => o.push('immediate'))
    process.nextTick(() => o.push('tick'))
    await later()
    return o.join()
  },
  async 'each immediate has its own ticks' () {
    const o = []
    setImmediate(() => { o.push('a'); process.nextTick(() => o.push('a-tick')) })
    setImmediate(() => o.push('b'))
    await later()
    return o.join()
  },
  async 'arguments and order of many ticks' () {
    const o = []
    for (let i = 0; i < 3000; i++) process.nextTick((a, b) => o.push(a + b), i, 1)
    await later()
    return o.length + ' ' + o[0] + ' ' + o[2999]
  },
  async 'a throw leaves the rest of the queue running' () {
    const o = []
    const seen = (e) => o.push('uncaught ' + e.message)
    process.on('uncaughtException', seen)
    process.nextTick(() => { throw new Error('one') })
    process.nextTick(() => o.push('two'))
    await later()
    process.removeListener('uncaughtException', seen)
    return o.join()
  },
  async 'nextTick of no function' () {
    try { process.nextTick(1); return 'taken' } catch (e) { return e.code + ' ' + e.message }
  },
  async 'a long stream' () {
    let n = 0
    await pipeline(Readable.from((function * () { for (let i = 0; i < 20000; i++) yield i })()), new PassThrough({ objectMode: true }), async (s) => { for await (const c of s) n += 1 })
    return String(n)
  }
}
export async function run () {
  const out = {}
  for (const [name, f] of Object.entries(cases)) {
    await new Promise((r) => setTimeout(r, 0))
    await null
    try { out[name] = await f() } catch (e) { out[name] = 'THROWS ' + e.message }
  }
  return out
}
`

function inNode (): Record<string, string> {
  const script = `${CASES}\nprocess.stdout.write(JSON.stringify(await run()))`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60000 })
  if (child.status !== 0) throw new Error(child.stderr)
  return JSON.parse(child.stdout) as Record<string, string>
}

async function inPage (): Promise<Record<string, string>> {
  const here = fileURLToPath(new URL('.', import.meta.url))
  const built = await esbuild.build({
    stdin: {
      resolveDir: here,
      loader: 'ts',
      contents: `
        import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../globals.ts'
        installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, globalThis)
        globalThis.out = import('cases:run').then((m) => m.run())
      `
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    plugins: [
      { name: 'cases', setup (build) {
        build.onResolve({ filter: /^cases:run$/ }, () => ({ path: 'run', namespace: 'cases' }))
        build.onLoad({ filter: /.*/, namespace: 'cases' }, () => ({ contents: CASES, resolveDir: here, loader: 'js' }))
      } },
      orivonShimPlugin()
    ]
  })
  const sandbox: Record<string, unknown> = { console, queueMicrotask, MessageChannel, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, Event, EventTarget, AbortController, AbortSignal, performance, crypto: globalThis.crypto }
  sandbox.window = undefined
  sandbox.self = sandbox
  runInNewContext(built.outputFiles[0]?.text ?? '', sandbox)
  return await (sandbox.out as Promise<Record<string, string>>)
}

describe('when a tick runs, beside Node', () => {
  let node: Record<string, string>
  let page: Record<string, string>
  beforeAll(async () => {
    node = inNode()
    page = await inPage()
  }, 120000)

  it('answers the same cases', () => {
    expect(Object.keys(page)).toEqual(Object.keys(node))
    expect(node['an async factory emits on the next tick']).toBe('heard')
  })

  it('answers each as Node does', () => {
    expect(page).toEqual(node)
  })
})

describe('the one difference: reactions chained deeper than the queue waits', () => {
  it('runs a tick after 60 reactions, as Node does, and not after 200', async () => {
    const { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } = await import('../globals.js')
    const target: Parameters<typeof installGlobals>[1] = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const after = async (length: number): Promise<number> => {
      let steps = 0
      let at = -1
      target.process?.nextTick(() => { at = steps })
      let chain = Promise.resolve()
      for (let i = 0; i < length; i++) chain = chain.then(() => { steps++ })
      await chain
      await new Promise<void>((resolve) => { target.process?.nextTick(resolve) })
      return at
    }
    expect(await after(60)).toBe(60)
    expect(await after(200)).toBeLessThan(200)
  })
})
