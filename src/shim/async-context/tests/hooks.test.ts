// What a program builds on async_hooks' hooks, in a bundle the plugin made, beside Node 24.11.1: a context map kept by
// `init`, `before`, `after` and `destroy`, and the context kept on the resources themselves, as Node's documentation
// shows both.

import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { bundle, drop, folder, run } from './support.js'

const PROGRAM = `import { createHook, executionAsyncId, executionAsyncResource } from 'async_hooks'
const log = []
const stores = new Map()
const key = Symbol('request')
let unmatched = 0
const open = []
createHook({
  init (id, type, trigger, resource) {
    if (stores.has(executionAsyncId())) stores.set(id, stores.get(executionAsyncId()))
    const current = executionAsyncResource()
    if (current) resource[key] = current[key]
  },
  before (id) { open.push(id) },
  after (id) { if (open.pop() !== id) unmatched++ },
  destroy (id) { stores.delete(id) }
}).enable()
const read = (where) => { log.push(where + ': ' + stores.get(executionAsyncId()) + ' ' + executionAsyncResource()[key]) }
const later = () => new Promise((resolve) => setTimeout(resolve, 5))
async function handle (name) {
  await null
  read(name + ' after an await')
  await later()
  read(name + ' after a timer')
  await Promise.resolve().then(() => { read(name + ' in a then') })
  await new Promise((resolve) => setImmediate(() => { read(name + ' in an immediate'); resolve() }))
  read(name + ' at the end')
}
const started = ['one', 'two'].map((name) => new Promise((done) => {
  setTimeout(() => {
    stores.set(executionAsyncId(), name)
    executionAsyncResource()[key] = name
    handle(name).then(done)
  }, 1)
}))
Promise.all(started).then(() => { setTimeout(() => console.log(JSON.stringify([log.sort(), unmatched])), 5) })
`

describe('hooks over awaits, in a bundle', () => {
  const dir = folder({ 'entry.mjs': PROGRAM })
  afterAll(() => { drop(dir) })

  it.each([['plain', {}], ['minified', { minify: true }]])('keeps each request its own context, %s', async (_name, options) => {
    const expected = run(join(dir, 'entry.mjs'))
    await bundle(dir, 'entry.mjs', options)
    expect(run(join(dir, 'out.mjs'))).toEqual(expected)
  }, 120_000)
})
