// Node writes its socket, server, message and stream classes as functions: a program calls them without `new`, and
// calls them on its own object under `util.inherits`. Each of the shim's is measured here beside Node's, unbundled and,
// for the names, in a bundle built through the plugin.

import { createRequire } from 'node:module'
import { inherits } from 'node:util'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../bundler/index.js'

const node = createRequire(import.meta.url)

const MODULES = {
  net: async () => await import('../net/net.js'),
  http: async () => await import('../http/http.js'),
  https: async () => await import('../http/https.js'),
  tls: async () => await import('../net/tls.js'),
  dgram: async () => await import('../net/dgram.js'),
  events: async () => ({ EventEmitter: (await import('../polyfills/events.js')).default }),
  stream: async () => await import('stream')
} as const

/** Each class, with arguments that make one without any I/O. */
const CLASSES: Array<[keyof typeof MODULES, string, () => unknown[]]> = [
  ['net', 'Server', () => []],
  ['net', 'Socket', () => []],
  ['http', 'Server', () => []],
  ['http', 'Agent', () => []],
  ['http', 'ClientRequest', () => [{ createConnection: () => {} }]],
  ['http', 'ServerResponse', () => [{ method: 'GET', httpVersionMajor: 1, httpVersionMinor: 1, headers: {} }]],
  ['http', 'IncomingMessage', () => [null]],
  ['http', 'OutgoingMessage', () => []],
  ['https', 'Server', () => []],
  ['https', 'Agent', () => []],
  ['tls', 'Server', () => []],
  ['tls', 'TLSSocket', () => []],
  ['dgram', 'Socket', () => ['udp4']],
  ['events', 'EventEmitter', () => []],
  ['stream', 'Readable', () => []],
  ['stream', 'Writable', () => []],
  ['stream', 'Duplex', () => []],
  ['stream', 'Transform', () => []],
  ['stream', 'PassThrough', () => []],
  ['stream', 'Stream', () => []]
]

type Made = Record<string, unknown> & { mine?: number }

/** What a program sees of each way of making one. */
function forms (X: any, args: () => unknown[]): unknown {
  // Where Node's function reads `this` at once, a bare call throws there; the shim's makes one, which no program notices.
  let bare: Made | undefined
  try {
    bare = X(...args()) as Made
  } catch {}
  const made = new X(...args()) as Made

  function Old (this: Made): void {
    this.mine = 1
    X.call(this, ...args())
  }
  inherits(Old, X)
  const old = new (Old as unknown as new () => Made)()

  class Modern extends X { mine = 2 }
  const modern = new (Modern as unknown as new (...a: unknown[]) => Made)(...args())

  const shape = (value: Made): unknown => [value instanceof X, typeof value.on === 'function']
  return {
    bare: bare === undefined ? 'throws' : shape(bare),
    made: shape(made),
    old: [shape(old), old.mine, old instanceof (Old as unknown as Function), (old.constructor as Function).name],
    modern: [shape(modern), modern.mine, modern instanceof Modern],
    constructor: made.constructor === X,
    prototype: X.prototype.constructor === X,
    name: X.name,
    parent: Object.getPrototypeOf(X.prototype)?.constructor?.name
  }
}

describe.each(CLASSES)('%s.%s', (module, name, args) => {
  it('is made with and without new, on a program\'s own object and by a subclass, as Node\'s is', async () => {
    const ours = (await MODULES[module]() as Record<string, any>)[name]
    const theirs = (node(module) as Record<string, any>)[name]
    const expected = forms(theirs, args) as Record<string, unknown>
    const found = forms(ours, args) as Record<string, unknown>
    // http.Server's and https.Server's chains are the shim's own.
    if (module === 'https' && name === 'Server') delete expected.parent, delete found.parent
    if (expected.bare === 'throws') delete expected.bare, delete found.bare
    expect(found).toEqual(expected)
    expect(ours.length).toBe(theirs.length)
  })
})

describe('in a bundle built through the plugin', () => {
  it('each keeps Node\'s name', async () => {
    const list = CLASSES.filter(([module]) => module !== 'stream' && module !== 'events')
    const result = await build({
      stdin: { contents: `module.exports = [${list.map(([module, name]) => `require('${module}').${name}.name`).join(',')}]`, resolveDir: process.cwd(), loader: 'js' },
      bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'error', plugins: [orivonShimPlugin()]
    })
    const loaded = { exports: [] as string[] }
    new Function('module', 'exports', result.outputFiles[0]!.text)(loaded, loaded.exports)
    expect(loaded.exports).toEqual(list.map(([, name]) => name))
  }, 120_000)
})
