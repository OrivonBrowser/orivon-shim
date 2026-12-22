// One small program for each way a rewritten function could do something else than the one written: what each answers is
// compared with Node's by cases.test.ts. Where a statement ends with no `;`, or a line starts with one, is what is tested.

import { AsyncLocalStorage } from 'node:async_hooks'

const als = new AsyncLocalStorage()
const store = () => als.getStore() ?? 'nobody'
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const message = () => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); resolve(store()) }
  port2.postMessage(0)
})

export default {
  async ['an arrow whose body starts on the next line'] () {
    const next = async () =>
      ({ id: 1 })
    const after = async () => // which one
      await 3
    const both = async (a) => /* one,
      two */ (await a, 'last')
    return [await next(), await after(), await both(1), await (async () =>
      [await 4])()]
  },
  async ['a bare yield before a closing bracket, and at the end of a line'] () {
    const seen = {}
    async function * g () {
      const [a, b] = [yield, yield 1]
      seen.a = a; seen.b = b
      const c = yield
      ;[seen.c] = [c]
      yield
      [seen.d, seen.e] = [1, 2]
      seen.f = yield yield
      return yield
    }
    const it = g()
    for (let i = 0; i < 9; i++) await it.next(i)
    return seen
  },
  async ['a statement that ends in an arrow, before a line that starts with a bracket'] () {
    const seen = []
    const one = async (c) => {
      if (c) return c ? 1 : () => {}
      (seen.push('never'))
    }
    const two = async (c) => {
      const f = async () => c ? 1 : () => {}
      [0].map(() => seen.push(typeof f))
      return seen.length
    }
    class Field {
      call = async () => seen ? 1 : () => {}
      ['name' + 1] () { return 'method' }
    }
    return [await one(1), await two(1), await one(0), new Field().name1(), await new Field().call(), seen]
  },
  async ['a loop over an array left early, by three requests at once'] () {
    const pick = async (how) => { all: for (;;) { for await (const row of [1, 2, 3]) { if (how === 0) break; if (how === 1) break all; return store() } break } return store() }
    const seen = []
    for (const how of [0, 1, 2]) seen.push(await Promise.all(['A', 'B', 'C'].map((name) => als.run(name, pick, how))))
    return seen
  },
  async ['nobody, after a request left such a loop'] () {
    const search = async () => { for await (const row of [1, 2, 3]) if (row === 1) break; return store() }
    const other = async () => { for (let i = 0; i < 6; i++) await null }
    await als.run('A', () => Promise.all([search(), search()]))
    const seen = [await message()]
    await Promise.all([als.run('A', search), other(), als.run('B', other)])
    return [...seen, await message(), await new Promise((resolve) => setTimeout(() => resolve(store())))]
  },
  async ['an iterator whose next() throws'] () {
    const rows = () => { let i = 0; return { [Symbol.iterator] () { return this }, next () { if (i++ > 0) throw new Error('bad row'); return { done: false, value: 1 } } } }
    const read = async () => { let seen; try { for await (const r of rows()) void r } catch { seen = store() } await 0; return [seen, store()] }
    const free = []
    const other = async () => { for (let i = 0; i < 9; i++) { await null; free.push(store()) } }
    return [await Promise.all([als.run('A', read), als.run('B', read), als.run('C', read), other()]), free, await message()]
  },
  async ['a generator told to return by another request while it runs'] () {
    const seen = []
    const rows = async function * () { yield 1; await later(5); yield 2 }
    const stream = async function * () { for await (const row of rows()) { seen.push(row, store()); yield row } }
    let g
    await als.run('A', async () => { g = stream(); await g.next(); void g.next() })
    await als.run('B', async () => { await g.return() })
    return seen
  },
  async ['a generator told to return while the promise it yields is pending, and while it is at a yield'] () {
    const seen = []
    const stream = async function * (value) { try { yield value } finally { seen.push(store()); await 0; seen.push(store()) } }
    for (const value of [later(5), 1]) {
      const g = als.run('A', stream, value)
      const first = als.run('A', () => g.next())
      if (value === 1) await first
      await als.run('B', () => g.return())
      await first
    }
    return seen
  },
  async ['four calls at once on a generator that delegates'] () {
    const seen = []
    const inner = async function * () { for (let i = 0; i < 3; i++) { seen.push(store()); yield i } }
    const outer = async function * () { yield * inner(); seen.push(store()) }
    await als.run('A', async () => { const g = outer(); await Promise.all([g.next(), g.next(), g.next(), g.next()]) })
    return seen
  },
  async ['a class called Promise that is not the page\'s'] () {
    const Page = globalThis.Promise
    const seen = []
    class Own { constructor (executor) { this.args = []; executor((v) => seen.push(v === thenable), () => {}, () => 'third') } }
    const thenable = { then () {} }
    const make = (Promise) => new Promise((resolve, reject, onCancel) => { seen.push(typeof onCancel); resolve(thenable) })
    make(Own)
    seen.push(make(Page) instanceof Page)
    return seen
  },
  async ['a promise whose executor is two expressions'] () {
    let n = 0
    return [await new Promise((n++, (resolve) => resolve(n))), n]
  },
  async ['what a pattern runs before the first statement of its block'] () {
    const seen = []
    const fail = async () => { await 0; throw {} }
    const read = async () => {
      try { await fail() } catch ({ a = seen.push(store()), [(seen.push(store()), 'b')]: b = class { static c = seen.push(store()) } }) { seen.push(typeof b) }
      for await (const { a = seen.push(store()) } of [{}]) void a
      const at = { set to (v) { seen.push(store()) } }
      for await ((seen.push(store()), at).to of [1]) void 0
      let { name } = { name: '' }
      try { await fail() } catch ({ f = () => {}, k = class {} }) { name = f.name + k.name }
      return name
    }
    return [await als.run('A', read), seen]
  },
  async ['what is closed or disposed of by a rejected await'] () {
    const seen = []
    const rows = { * [Symbol.iterator] () { try { yield 1; yield 2 } finally { seen.push(store()) } } }
    const closed = async () => { for (const row of rows) await Promise.reject(row) }
    const disposed = async () => { using a = { [Symbol.dispose] () { seen.push(store()) } }, b = a; await Promise.reject(3) }
    const returned = async function * () { for (const row of rows) return later(1) }
    return [await Promise.allSettled([als.run('A', closed), als.run('B', disposed), als.run('C', () => returned().next())]), seen, await message()]
  },
  async ['a value whose then is read late, returned out of a try'] () {
    const seen = []
    const read = async () => { try { return { get then () { seen.push('then'); return undefined }, kept: 1 } } finally { seen.push('finally') } }
    return [(await read()).kept, seen]
  },
  async ['an import() whose name is computed'] () {
    const seen = []
    const name = () => { seen.push(store()); return './given.mjs' }
    const read = async () => { const a = await import('./given.mjs'); seen.push(store()); const b = await import(`./giv${(seen.push(store()), 'en')}.mjs`); return [a.default, b.default, store()] }
    return [await als.run('A', read), seen]
  },
  async ['an import() of what is not there, in a try'] () {
    const read = async () => { try { await import('not-installed-anywhere') } catch { return store() } }
    return await als.run('A', read)
  },
  async ['a function read as text'] () {
    const read = async (v) => { await 0; return v * 2 }
    const text = Function.prototype.toString
    return [text.call(text), text.name, text.length, 'prototype' in text, String(Math.max), typeof (0, eval)('(' + read + ')')]
  }
}
