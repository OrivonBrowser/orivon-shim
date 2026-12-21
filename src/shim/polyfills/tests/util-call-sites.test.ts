// util.getCallSites against Node 24's own, in three ways. A child `node` probes each kind of frame with Node's
// function and with a capture of the raw V8 stack text from the same call position, and the text, parsed here, must
// give Node's objects key by key (positions included: the child's code is not source-mapped). The same frames are
// probed in this file, where the test runner maps stack text back to the TypeScript source, so only the names, the
// script and the frame count are compared. Canned stacks hold the frames no child can make: the engine's own, the
// `async` ones, nested eval, a script URL with a port.

import { execFileSync } from 'node:child_process'
import { getCallSites as nodeGetCallSites } from 'node:util'
import { describe, expect, it } from 'vitest'
import util, { getCallSites, setTraceSigInt } from '../util.js'
import { callSitesOfStack, type CallSite } from '../util-call-sites.js'

type Probe = (frameCount?: number) => CallSite[]
const PROBES: Probe[] = [nodeGetCallSites as unknown as Probe, getCallSites as Probe]

/** The answers of Node's function and this module's, from one call site: Node's first. */
function both (count = 3, from: (probe: Probe) => CallSite[] = (probe) => probe(count)): [CallSite[], CallSite[]] {
  const [node, ours] = PROBES.map((probe) => from(probe)) as [CallSite[], CallSite[]]
  return [node, ours]
}

/** A call site without its script id (a number of the engine's in Node, of this module's here) and, in this file, its position. */
const bare = (sites: CallSite[]): unknown[] => sites.map(({ scriptId, functionName, scriptName }) => { expect(typeof scriptId).toBe('string'); return { functionName, scriptName } })

function expectSame ([node, ours]: [CallSite[], CallSite[]]): void {
  expect(ours.length).toBe(node.length)
  expect(bare(ours).filter((site) => !String((site as { scriptName: string }).scriptName).startsWith('node:'))).toEqual(bare(node).filter((site) => !String((site as { scriptName: string }).scriptName).startsWith('node:')))
  for (const site of ours) {
    expect(site.lineNumber).toBeGreaterThan(0)
    expect(site.columnNumber).toBeGreaterThan(0)
  }
}

describe('getCallSites frame by frame against Node, in this file', () => {
  it('a function called from the top level of the test', () => {
    function top (): [CallSite[], CallSite[]] { return both() }
    expectSame(top())
  })

  it('a method of an object and of a class, and a static method', () => {
    const object = { method (): [CallSite[], CallSite[]] { return both() } }
    class Thing {
      method (): [CallSite[], CallSite[]] { return both() }
      static make (): [CallSite[], CallSite[]] { return both() }
    }
    expectSame(object.method())
    expectSame(new Thing().method())
    expectSame(Thing.make())
  })

  it('a getter, a constructor, a subclass constructor and a generator', () => {
    let seen: [CallSite[], CallSite[]] | undefined
    class Base {
      constructor () { seen = both() }
      get value (): [CallSite[], CallSite[]] { return both() }
      * items (): Generator<[CallSite[], CallSite[]]> { yield both() }
    }
    class Derived extends Base {
      constructor () { super(); seen = both() }
    }
    new Base()
    expectSame(seen!)
    new Derived()
    expectSame(seen!)
    expectSame(new Base().value)
    expectSame([...new Base().items()][0]!)
  })

  it('an arrow, an anonymous function and a named function expression', () => {
    const arrow = (): [CallSite[], CallSite[]] => both()
    const anonymous = [function (): [CallSite[], CallSite[]] { return both() }][0]!
    const named = function inner (): [CallSite[], CallSite[]] { return both() }
    expectSame(arrow())
    expectSame(anonymous())
    expectSame(named())
  })

  it('a callback the engine calls, whose own frame Node leaves out', () => {
    const [node, ours] = [1].map(() => both(3))[0]!
    expectSame([node, ours])
    expect(ours.every((site) => site.functionName !== 'map')).toBe(true)
  })

  it('a promise executor, a then callback and a call through Reflect.apply, call and bind', () => {
    let fromExecutor: [CallSite[], CallSite[]] | undefined
    new Promise<void>((resolve) => { fromExecutor = both(4); resolve() })
    expectSame(fromExecutor!)
    function target (): [CallSite[], CallSite[]] { return both() }
    expectSame(Reflect.apply(target, null, []))
    expectSame(target.call({}))
    expectSame(target.bind(null)())
  })

  it('an async function after an await, with no async frame in the list', async () => {
    async function later (): Promise<[CallSite[], CallSite[]]> { await 0; return both(2) }
    const [node, ours] = await later()
    expectSame([node, ours])
    expect(ours.some((site) => site.functionName.startsWith('async'))).toBe(false)
  })

  it('code made by eval and by new Function, which has no script name', () => {
    const ran = (0, eval)('(function evaluated (probes) { return probes.map((probe) => probe(2)) })')(PROBES) as CallSite[][]
    expect(bare(ran[1]!)).toEqual(bare(ran[0]!))
    expect(ran[1]![1]).toMatchObject({ functionName: 'evaluated', scriptName: '', lineNumber: 1 })
    const made = new Function('probes', 'return probes.map((probe) => probe(2))')(PROBES) as CallSite[][]
    expect(bare(made[1]!)).toEqual(bare(made[0]!))
    expect(made[1]![0]).toMatchObject({ functionName: 'eval', scriptName: '' })
  })

  it('a symbol-keyed method and a method called through a prototype', () => {
    const key = Symbol('s')
    const object = { [key] (): [CallSite[], CallSite[]] { return both() } }
    expectSame(object[key]())
    const child = Object.create({ inherited (): [CallSite[], CallSite[]] { return both() } }) as { inherited: () => [CallSite[], CallSite[]] }
    expectSame(child.inherited())
  })

  it('every frameCount from 1 to the depth of the stack', () => {
    function level (depth: number): [CallSite[], CallSite[]][] {
      return depth > 0 ? level(depth - 1) : [1, 2, 3, 4, 5].map((count) => both(count))
    }
    for (const pair of level(3)) expectSame(pair)
  })

  it('a fractional frameCount, as Node truncates it', () => {
    expectSame(both(2.9))
    expectSame(both(1.5))
  })

  it('options as the first argument, with or without frameCount', () => {
    expectSame(both(0, (probe) => (probe as unknown as (count: number, options: object) => CallSite[])(2, {})))
    expectSame(both(0, (probe) => (probe as unknown as (count: number, options: object) => CallSite[])(2, { sourceMap: true })))
    // Ten frames is the default, and the page's Error.stackTraceLimit is ten with the engine's own frames counted: a prefix of Node's list.
    for (const call of [
      (probe: Probe) => (probe as unknown as (options: object) => CallSite[])({}),
      (probe: Probe) => (probe as unknown as (options: object) => CallSite[])({ sourceMap: false }),
      (probe: Probe) => (probe as unknown as (count: undefined, options: object) => CallSite[])(undefined, {}),
      (probe: Probe) => probe()
    ]) {
      const [node, ours] = both(0, call)
      expect(ours.length).toBeGreaterThan(4)
      expect(bare(ours)).toEqual(bare(node).slice(0, ours.length))
    }
  })
})

/** The child's probes: for each kind of frame, Node's call sites and the raw V8 stack text, taken from one call position. */
const CHILD = `
const util = require('util')
const grab = (n) => { const holder = {}; Error.captureStackTrace(holder, grab); return holder.stack }
const fns = [util.getCallSites, grab]
const probe = (n) => fns.map((fn) => fn(n))
function plain () { return probe(4) }
const object = { method () { return probe(4) }, arrow: () => probe(4), named: function inner () { return probe(4) } }
class K {
  constructor () { this.made = probe(4) }
  method () { return probe(4) }
  static make () { return probe(4) }
  get value () { return probe(4) }
  * items () { yield probe(4) }
  #hidden () { return probe(4) }
  callHidden () { return this.#hidden() }
}
class D extends K { constructor () { super(); this.derived = probe(4) } }
const key = Symbol('s')
const kinds = {
  function: () => plain(),
  method: () => object.method(),
  arrow: () => object.arrow(),
  namedExpression: () => object.named(),
  anonymous: () => [function () { return probe(4) }][0](),
  classMethod: () => new K().method(),
  static: () => K.make(),
  getter: () => new K().value,
  constructor: () => new K().made,
  subclass: () => new D().derived,
  generator: () => [...new K().items()][0],
  privateMethod: () => new K().callHidden(),
  symbol: () => ({ [key] () { return probe(4) } })[key](),
  bound: () => plain.bind(null)(),
  call: () => plain.call({}),
  apply: () => plain.apply([]),
  reflect: () => Reflect.apply(plain, null, []),
  map: () => [1].map(() => probe(4))[0],
  promise: () => { let r; new Promise((resolve) => { r = probe(4); resolve() }); return r },
  eval: () => eval('probe(3)'),
  newFunction: () => new Function('probe', 'return probe(3)')(probe),
  nested: () => (() => (() => probe(4))())(),
  async: () => (async function later () { await 0; return probe(3) })(),
  asyncChain: () => (async function first () { await 0; return (async function second () { await 0; return probe(4) })() })(),
  timer: () => new Promise((resolve) => setTimeout(function tick () { resolve(probe(3)) }, 1)),
  then: () => Promise.resolve().then(function onFulfilled () { return probe(3) })
}
Promise.all(Object.entries(kinds).map(async ([kind, run]) => [kind, await run()])).then((entries) => process.stdout.write(JSON.stringify(Object.fromEntries(entries))))
`

describe('the text of a real V8 stack, parsed, against Node\'s own call sites', () => {
  const answers = JSON.parse(execFileSync(process.execPath, ['--no-warnings', '-e', CHILD], { encoding: 'utf8' })) as Record<string, [CallSite[], string]>

  it('probes every kind of frame', () => {
    expect(Object.keys(answers).length).toBeGreaterThan(20)
  })

  for (const [kind, [node, stack]] of Object.entries(answers)) {
    it(`gives Node's objects for ${kind}, positions included`, () => {
      const ours = callSitesOfStack(stack, node.length)
      expect(ours.length).toBe(node.length)
      // Node's own frames (`process.processTicksAndRejections`) are named by a lower-case type the text cannot tell from an inferred name.
      const own = (sites: CallSite[]): CallSite[] => sites.filter((site) => !site.scriptName.startsWith('node:'))
      expect(own(ours).map(({ scriptId, ...rest }) => { expect(typeof scriptId).toBe('string'); return rest })).toEqual(own(node).map(({ scriptId, ...rest }) => rest))
      expect(own(ours).length).toBeGreaterThan(0)
      expect(Object.keys(ours[0]!)).toEqual(Object.keys(node[0]!))
    })
  }
})

describe('what a call site is', () => {
  const [node, ours] = both(2)

  it('has Node\'s six keys in Node\'s order, on an object with no prototype', () => {
    expect(Object.keys(ours[0]!)).toEqual(Object.keys(node[0]!))
    expect(Object.keys(ours[0]!)).toEqual(['functionName', 'scriptId', 'scriptName', 'lineNumber', 'columnNumber', 'column'])
    expect(Object.getPrototypeOf(ours[0]!)).toBeNull()
    expect(Object.getPrototypeOf(node[0]!)).toBeNull()
  })

  it('has positions that are numbers, 1-based, with column equal to columnNumber', () => {
    for (const site of ours) {
      expect(site.lineNumber).toBeGreaterThan(0)
      expect(site.columnNumber).toBeGreaterThan(0)
      expect(site.column).toBe(site.columnNumber)
    }
  })

  it('gives one script one id', () => {
    const [first, second] = both(3)[1]
    expect(first!.scriptName).toBe(second!.scriptName)
    expect(first!.scriptId).toBe(second!.scriptId)
  })

  it('leaves the page\'s own error settings alone', () => {
    const prepare = Error.prepareStackTrace
    const limit = Error.stackTraceLimit
    getCallSites(5)
    expect(Error.prepareStackTrace).toBe(prepare)
    expect(Error.stackTraceLimit).toBe(limit)
  })

  it('lists no more frames than the page\'s Error.stackTraceLimit allows', () => {
    const limit = Error.stackTraceLimit
    try {
      Error.stackTraceLimit = 2
      expect(getCallSites(10).length).toBeLessThanOrEqual(2)
      Error.stackTraceLimit = 0
      expect(getCallSites(10)).toEqual([])
    } finally {
      Error.stackTraceLimit = limit
    }
  })
})

describe('getCallSites arguments against Node', () => {
  function outcome (call: () => unknown): unknown {
    try {
      return { value: (call() as unknown[]).length > 0 }
    } catch (error) {
      const { name, code, message } = error as { name: string, code?: string, message: string }
      return { error: { name, code, message } }
    }
  }
  const call = (probe: Probe, ...args: unknown[]): CallSite[] => (probe as (...a: unknown[]) => CallSite[])(...args)

  const ARGUMENTS: unknown[][] = [
    [0], [201], [1.5], ['a'], [-1], [NaN], [Infinity], [-Infinity], [null], [undefined], [{}], ['3'], [true], [200], [1], [2 ** 40],
    [[]], [() => 1], [Symbol('x')], [10n],
    [null, undefined], [2, null], [2, 1], [2, 'a'], [2, []], [2, {}], [2, undefined], [2, { sourceMap: 1 }], [2, { sourceMap: 'x' }], [2, { sourceMap: null }],
    [2, { sourceMap: true }], [2, { sourceMap: false }], [undefined, {}], [undefined, { sourceMap: true }], [{ sourceMap: 1 }], [{ sourceMap: false }],
    [0, {}], [201, {}], ['a', {}], [NaN, {}], [{}, {}], [{}, undefined]
  ]

  for (const args of ARGUMENTS) {
    it(`answers or throws as Node does for (${args.map((arg) => (typeof arg === 'symbol' || typeof arg === 'bigint' ? String(arg) : typeof arg === 'function' ? 'function' : JSON.stringify(arg) ?? 'undefined')).join(', ')})`, () => {
      expect(outcome(() => call(getCallSites as Probe, ...args))).toEqual(outcome(() => call(nodeGetCallSites as unknown as Probe, ...args)))
    })
  }

  it('is the util module\'s member, with Node\'s name and length', () => {
    expect(util.getCallSites).toBe(getCallSites)
    expect(getCallSites.name).toBe(nodeGetCallSites.name)
    expect(getCallSites.length).toBe(nodeGetCallSites.length)
  })
})

describe('call sites from the text of a V8 stack', () => {
  const stack = (...lines: string[]): string => ['Error', ...lines.map((line) => `    at ${line}`)].join('\n')
  const shape = (sites: CallSite[]): unknown[] => sites.map(({ scriptId, ...rest }) => rest)

  it('reads a function, a method, a constructor, a getter and a frame with no function name', () => {
    expect(shape(callSitesOfStack(stack(
      'render (https://app.invalid/assets/index-a1b2.js:10:20)',
      'Object.load (https://app.invalid/assets/index-a1b2.js:30:4)',
      'new Widget (https://app.invalid/assets/index-a1b2.js:40:9)',
      'Widget.get size [as size] (https://app.invalid/assets/index-a1b2.js:50:1)',
      'https://app.invalid/assets/index-a1b2.js:60:2'
    ), 10))).toEqual([
      { functionName: 'render', scriptName: 'https://app.invalid/assets/index-a1b2.js', lineNumber: 10, columnNumber: 20, column: 20 },
      { functionName: 'load', scriptName: 'https://app.invalid/assets/index-a1b2.js', lineNumber: 30, columnNumber: 4, column: 4 },
      { functionName: 'Widget', scriptName: 'https://app.invalid/assets/index-a1b2.js', lineNumber: 40, columnNumber: 9, column: 9 },
      { functionName: 'get size', scriptName: 'https://app.invalid/assets/index-a1b2.js', lineNumber: 50, columnNumber: 1, column: 1 },
      { functionName: '', scriptName: 'https://app.invalid/assets/index-a1b2.js', lineNumber: 60, columnNumber: 2, column: 2 }
    ])
  })

  it('reads a script URL with a port, a query and a hash', () => {
    expect(shape(callSitesOfStack(stack('f (http://localhost:5173/src/main.ts?t=1:7:8)', 'g (blob:https://app.invalid/6f0c:2:3)'), 10))).toEqual([
      { functionName: 'f', scriptName: 'http://localhost:5173/src/main.ts?t=1', lineNumber: 7, columnNumber: 8, column: 8 },
      { functionName: 'g', scriptName: 'blob:https://app.invalid/6f0c', lineNumber: 2, columnNumber: 3, column: 3 }
    ])
  })

  it('reads eval code by its own position and gives it no script name, nested or not', () => {
    expect(shape(callSitesOfStack(stack(
      'eval (eval at <anonymous> (https://app.invalid/a.js:6:14), <anonymous>:1:6)',
      'inner (eval at outer (eval at <anonymous> (https://app.invalid/a.js:1:1), <anonymous>:3:4), <anonymous>:5:6)'
    ), 10))).toEqual([
      { functionName: 'eval', scriptName: '', lineNumber: 1, columnNumber: 6, column: 6 },
      { functionName: 'inner', scriptName: '', lineNumber: 5, columnNumber: 6, column: 6 }
    ])
  })

  it('keeps the name a sourceURL gives eval code', () => {
    expect(shape(callSitesOfStack(stack('evf (foo.js:2:25)'), 10))).toEqual([{ functionName: 'evf', scriptName: 'foo.js', lineNumber: 2, columnNumber: 25, column: 25 }])
  })

  it('leaves out the engine\'s own frames and the async frames, and stops at frameCount', () => {
    const lines = [
      'Array.map (<anonymous>)', 'new Promise (<anonymous>)', 'Array.forEach (native)', 'Promise.all (index 0)',
      'async outer (https://app.invalid/a.js:5:5)', 'one (https://app.invalid/a.js:1:1)', 'two (https://app.invalid/a.js:2:2)', 'three (https://app.invalid/a.js:3:3)'
    ]
    expect(callSitesOfStack(stack(...lines), 2).map((site) => site.functionName)).toEqual(['one', 'two'])
    expect(callSitesOfStack(stack(...lines), 10).map((site) => site.functionName)).toEqual(['one', 'two', 'three'])
  })

  it('reads the receiver\'s type off a method, keeps a name V8 inferred from an assignment, and gives an anonymous method no name', () => {
    const names = (...lines: string[]): string[] => callSitesOfStack(stack(...lines.map((line) => `${line} (https://app.invalid/a.js:1:1)`)), 10).map((site) => site.functionName)
    expect(names('Object.<anonymous>', 'Foo.run', 'Object.f [as g]', 'HTMLButtonElement.onclick')).toEqual(['', 'run', 'f', 'onclick'])
    expect(names('exports.handler', 'o.x', 'new Foo.Bar', 'new Foo')).toEqual(['exports.handler', 'o.x', 'Foo.Bar', 'Foo'])
    expect(names('get size', 'A.get size [as size]', '#priv', '[s]')).toEqual(['get size', 'get size', '#priv', '[s]'])
  })

  it('gives the same script the same id and another script another', () => {
    const sites = callSitesOfStack(stack('a (https://app.invalid/a.js:1:1)', 'b (https://app.invalid/a.js:2:2)', 'c (https://app.invalid/b.js:1:1)'), 10)
    expect(sites[0]!.scriptId).toBe(sites[1]!.scriptId)
    expect(sites[2]!.scriptId).not.toBe(sites[0]!.scriptId)
  })

  it('answers no frames for a stack with none', () => {
    expect(callSitesOfStack('Error', 10)).toEqual([])
    expect(callSitesOfStack('', 10)).toEqual([])
  })
})

describe('setTraceSigInt', () => {
  it('answers undefined for any value and keeps nothing, as Node does on the main thread', () => {
    for (const value of [true, false, 1, 'a', undefined, null, {}]) expect(setTraceSigInt(value)).toBeUndefined()
  })

  it('has Node\'s name and length, and is the util module\'s member', async () => {
    const { setTraceSigInt: nodeSetTraceSigInt } = await import('node:util')
    expect(setTraceSigInt.name).toBe(nodeSetTraceSigInt.name)
    expect(setTraceSigInt.length).toBe(nodeSetTraceSigInt.length)
    expect(util.setTraceSigInt).toBe(setTraceSigInt)
  })

  it('refuses in a thread, with Node\'s error', () => {
    const key = Symbol.for('orivon.worker_threads')
    const scope = globalThis as unknown as Record<symbol, unknown>
    scope[key] = { threadId: 1 }
    try {
      expect(() => setTraceSigInt(true)).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_WORKER_UNSUPPORTED_OPERATION', message: 'Calling util.setTraceSigInt is not supported in workers' }))
    } finally {
      Reflect.deleteProperty(scope, key)
    }
  })
})
