// `events` as a page's bundle has it: through the shim's esbuild plugin on the browser platform, every way an app
// names the module is the one function, `stream` extends it, a constructor that calls it without `new` works, and
// `once` is the page's own (it honours a signal), not the npm package's.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonEventsUnderTest'

interface Reached {
  readonly names: unknown[]
  readonly sameFunction: boolean[]
  readonly legacy: unknown
  readonly streamIsEmitter: boolean
  readonly aborted: Promise<unknown>
  readonly arrived: Promise<unknown>
  readonly onMissing: unknown
  readonly unheard: unknown
}

async function pageBundle (): Promise<Reached> {
  const entry = [
    "import * as namespace from 'events'",
    "import EE, { EventEmitter, once, on } from 'events'",
    "import * as prefixed from 'node:events'",
    "import { Readable, Stream } from 'stream'",
    "import { inherits } from 'util'",
    'function Legacy () { EE.call(this); this.made = true }',
    'inherits(Legacy, EE)',
    'const legacy = new Legacy()',
    'const seen = []',
    "legacy.on('x', (value) => seen.push(value))",
    "legacy.emit('x', 1)",
    'const emitter = new EE()',
    'const thrown = (() => { try { emitter.emit("error", "text") } catch (error) { return [error.code, error.message, Object.keys(error)] } })()',
    `globalThis.${RESULT} = {`,
    "  names: [typeof namespace.default, typeof namespace.once, typeof namespace.init, typeof namespace.listenerCount, namespace.defaultMaxListeners, typeof on],",
    "  sameFunction: [EE === EventEmitter, EE === namespace.default, EE === namespace.EventEmitter, EE === require('events'), EE === require('node:events'), EE === prefixed.default, EE.EventEmitter === EE],",
    '  legacy: [legacy instanceof EE, legacy instanceof Legacy, seen, legacy.made, Object.keys(legacy)],',
    '  streamIsEmitter: new Readable() instanceof EE && Object.getPrototypeOf(Stream.prototype) === EE.prototype,',
    "  aborted: once(new EE(), 'x', { signal: AbortSignal.abort() }).then(() => 'resolved', (error) => [error.name, error.code]),",
    "  arrived: (() => { const target = new EE(); const waiting = once(target, 'y'); target.emit('y', 1, 2); return waiting })(),",
    '  onMissing: on,',
    '  unheard: thrown',
    '}'
  ].join('\n')
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO_ROOT, sourcefile: 'events-entry.js', loader: 'js' },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    plugins: [orivonShimPlugin()],
    logLevel: 'silent'
  })
  const text = built.outputFiles[0]?.text
  if (text === undefined) throw new Error('esbuild wrote nothing for the events entry')
  // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
  new Function(text)()
  const reached = (globalThis as unknown as Record<string, Reached | undefined>)[RESULT]
  if (reached === undefined) throw new Error('the bundle did not run to its end')
  return reached
}

describe('events in a page bundle', () => {
  let reached: Reached
  beforeAll(async () => { reached = await pageBundle() }, 60_000)

  it('is one function under every name, with the names the page builds', () => {
    expect(reached.sameFunction).toEqual([true, true, true, true, true, true, true])
    expect(reached.names).toEqual(['function', 'function', 'function', 'function', 10, 'undefined'])
  })

  it('is called without new by a legacy constructor, and `stream` extends the same emitter', () => {
    expect(reached.legacy).toEqual([true, true, [1], true, ['_events', '_eventsCount', '_maxListeners', 'made']])
    expect(reached.streamIsEmitter).toBe(true)
  })

  it('throws Node\'s ERR_UNHANDLED_ERROR for an unheard error event of a string', () => {
    expect(reached.unheard).toEqual(['ERR_UNHANDLED_ERROR', "Unhandled error. ('text')", ['code', 'context']])
  })

  it('has `once` of the page: it rejects at once for a signal aborted already, and resolves with the arguments', async () => {
    expect(await reached.aborted).toEqual(['AbortError', 'ABORT_ERR'])
    expect(await reached.arrived).toEqual([1, 2])
  })
})
