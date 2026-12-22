// The function `AsyncResource#bind` answers, held to Node 24.11.1's own: the keys it has, its `name`, `length` and `prototype`, the
// `asyncResource` accessor (enumerable, get and set both deprecated) and the DEP0172 warning, which Node gives once for the whole
// process. Node's side runs in a child process, since Node warns once and a test process may have warned already.

import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** The facts about both forms of a bound function, written once and run by Node and by the shim alike. */
const FACTS = `
async function facts (AsyncResource) {
  const warnings = []
  process.on('warning', (warning) => { warnings.push([warning.name, warning.code, warning.message].join(' ')) })
  const shape = (d) => d === undefined ? null : ({ accessor: 'get' in d, enumerable: d.enumerable, configurable: d.configurable, writable: d.writable ?? null, get: d.get ? [d.get.name, d.get.length] : null, set: d.set ? [d.set.name, d.set.length] : null })
  const resource = new AsyncResource('x')
  const other = new AsyncResource('y')
  const plain = resource.bind(function f (a) {})
  const withThis = resource.bind(function g (a, b) {}, { me: 1 })
  const forms = {}
  for (const [label, bound] of [['plain', plain], ['withThis', withThis]]) {
    forms[label] = {
      keys: Reflect.ownKeys(bound).map(String), name: bound.name, length: bound.length, hasPrototype: 'prototype' in bound,
      lengthDescriptor: shape(Object.getOwnPropertyDescriptor(bound, 'length')), asyncResource: shape(Object.getOwnPropertyDescriptor(bound, 'asyncResource'))
    }
  }
  const warnedAt = []
  const sawResource = plain.asyncResource === resource
  await new Promise((resolve) => setImmediate(resolve))
  warnedAt.push(warnings.length)
  void plain.asyncResource
  withThis.asyncResource = other
  const sawOther = withThis.asyncResource === other
  const untouched = plain.asyncResource === resource
  await new Promise((resolve) => setImmediate(resolve))
  warnedAt.push(warnings.length)
  return { forms, sawResource, sawOther, untouched, warnings, warnedAt }
}
`

interface Facts {
  forms: Record<string, unknown>
  sawResource: boolean
  sawOther: boolean
  untouched: boolean
  warnings: string[]
  warnedAt: number[]
}

function nodeFacts (): Facts {
  const script = `import { AsyncResource } from 'node:async_hooks'\n${FACTS}\nconsole.log(JSON.stringify(await facts(AsyncResource)))`
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '' } })) as Facts
}

async function shimFacts (): Promise<Facts> {
  vi.resetModules()
  const { AsyncResource } = await import('../async-resource.js')
  const run = new Function(`${FACTS}\nreturn facts`)() as (resource: unknown) => Promise<Facts>
  return await run(AsyncResource)
}

afterEach(() => { vi.restoreAllMocks() })

describe('a bound function is built as Node builds it', () => {
  const node = nodeFacts()

  it('has Node\'s keys, name, length and prototype in both forms, and the asyncResource accessor Node defines', async () => {
    const shim = await shimFacts()
    expect(shim.forms).toEqual(node.forms)
    expect(shim.forms.withThis).toMatchObject({ name: 'bound runInAsyncScope', hasPrototype: false })
    expect(shim.forms.plain).toMatchObject({ name: 'bound', hasPrototype: true })
  })

  it('warns DEP0172 once for the whole page, on the first read or write, and holds the value a write gives', async () => {
    const shim = await shimFacts()
    expect(node.warnings).toEqual(['DeprecationWarning DEP0172 The asyncResource property on bound functions is deprecated'])
    expect(shim.warnings).toEqual(node.warnings)
    expect(shim.warnedAt).toEqual(node.warnedAt)
    expect([shim.sawResource, shim.sawOther, shim.untouched]).toEqual([node.sawResource, node.sawOther, node.untouched])
  })

  it('warns nothing when deprecation warnings are off', async () => {
    const before = process.noDeprecation
    process.noDeprecation = true
    try {
      const shim = await shimFacts()
      expect(shim.warnings).toEqual([])
      expect(shim.sawResource).toBe(true)
    } finally {
      process.noDeprecation = before ?? false
    }
  })

  it('calls the function in the resource\'s scope with the call\'s `this` and its arguments, or with the `this` it was bound to', async () => {
    vi.resetModules()
    const { AsyncResource } = await import('../async-resource.js')
    const resource = new AsyncResource('scope')
    const seen: unknown[] = []
    const holder = { run: resource.bind(function (this: unknown, ...args: unknown[]) { seen.push([this, args]) }) }
    holder.run(1, 2)
    const fixed = resource.bind(function (this: unknown, ...args: unknown[]) { seen.push([this, args]) }, 'me')
    fixed(3)
    expect(seen).toEqual([[holder, [1, 2]], ['me', [3]]])
  })
})
