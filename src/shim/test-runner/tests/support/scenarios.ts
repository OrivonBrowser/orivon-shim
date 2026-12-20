// Small suites that run unchanged on Node's `node:test` and on the shim's harness. Node's events for each are kept in
// `fixtures/<name>.json` (recorded by `record-node.mjs` with Node 24.11.1), and `scenarios.test.ts` holds the shim's
// events to them. A scenario ends with the log it kept, as a diagnostic, when its order is what it is about.

import assert from 'node:assert'

export interface Api {
  test: any
  it: any
  describe: any
  suite: any
  before: any
  after: any
  beforeEach: any
  afterEach: any
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

export const scenarios: Record<string, (api: Api) => void> = {
  'pass-and-fail' ({ test }) {
    test('passes', () => {})
    test('throws', () => { throw new Error('boom') })
    test('rejects', async () => { throw new TypeError('async boom') })
    test('assertion fails', () => { assert.strictEqual(1, 2) })
    test('callback style', (_t: any, done: any) => { setImmediate(done) })
    test('callback with error', (_t: any, done: any) => { setImmediate(() => { done(new Error('from callback')) }) })
    test('callback and promise', async (_t: any, done: any) => { done() })
    test('callback twice', (_t: any, done: any) => { done(); done() })
    test('throws a string', () => { throw 'plain string' }) // eslint-disable-line no-throw-literal
  },

  'names' ({ test }) {
    test('named', () => {})
    test(function declared () {})
    test(() => {})
    test({ skip: true }, () => {})
    test('options without a function', { todo: true })
    test('inspects', (t: any) => { t.diagnostic(`${t.name}|${t.fullName}`) })
  },

  'skip-and-todo' ({ test, describe, it }) {
    test('skip true', { skip: true }, () => { throw new Error('never runs') })
    test('skip reason', { skip: 'not now' }, () => { throw new Error('never runs') })
    test('todo true', { todo: true }, () => {})
    test('todo reason that fails', { todo: 'later' }, () => { throw new Error('still todo') })
    test('skip in the body', (t: any) => { t.skip('changed my mind') })
    test('todo in the body', (t: any) => { t.todo('half done'); throw new Error('half done') })
    test.skip('skip method', () => {})
    test.todo('todo method', () => {})
    describe('skipped suite', { skip: true }, () => { it('inside', () => {}) })
    describe('todo suite', { todo: true }, () => { it('inside fails', () => { throw new Error('todo failure') }) })
  },

  'subtests' ({ test }) {
    test('parent', async (t: any) => {
      await t.test('first', () => {})
      await t.test('second', async (t2: any) => {
        await t2.test('deep', () => {})
        await t2.test('deep failure', () => { throw new Error('deep') })
      })
      await t.test('third', () => {})
    })
    test('subtests that are not awaited', async (t: any) => {
      t.test('slow', async () => { await sleep(10) })
      t.test('fast', () => {})
    })
    test('subtests count as a failure', async (t: any) => {
      await t.test('bad', () => { throw new Error('bad') })
    })
    let late: (() => Promise<void>) | undefined
    test('parent that ends', (t: any) => { late = () => t.test('too late', () => {}) })
    test('declares into a parent that ended', () => { void (late as () => Promise<void>)() })
  },

  'lifecycle-order' ({ test, describe, it, before, after, beforeEach, afterEach }) {
    const log: string[] = []
    before(() => { log.push('root before') })
    after(() => { log.push('root after') })
    beforeEach(() => { log.push('root beforeEach') })
    afterEach(() => { log.push('root afterEach') })
    describe('outer', () => {
      before(() => { log.push('outer before') })
      after(() => { log.push('outer after') })
      beforeEach(() => { log.push('outer beforeEach') })
      afterEach(() => { log.push('outer afterEach 1') })
      afterEach(() => { log.push('outer afterEach 2') })
      it('one', () => { log.push('one') })
      describe('inner', () => {
        beforeEach(() => { log.push('inner beforeEach') })
        afterEach(() => { log.push('inner afterEach') })
        it('two', () => { log.push('two') })
      })
      it('three', (t: any) => {
        t.beforeEach(() => { log.push('t.beforeEach') })
        t.afterEach(() => { log.push('t.afterEach') })
        return t.test('sub', () => { log.push('sub') })
      })
    })
    test('plain', () => { log.push('plain') })
    test('log', (t: any) => { t.diagnostic(log.join(',')) })
  },

  'hook-failures' ({ test, describe, it, before, after, beforeEach, afterEach }) {
    describe('before throws', () => {
      before(() => { throw new Error('before failed') })
      it('never runs', () => {})
    })
    describe('beforeEach throws', () => {
      beforeEach(() => { throw new Error('beforeEach failed') })
      it('never runs either', () => {})
    })
    describe('afterEach runs after a failure', () => {
      afterEach((t: any) => { t.diagnostic('afterEach ran') })
      it('fails', () => { throw new Error('test failed') })
      it('passes', () => {})
    })
    describe('after throws', () => {
      after(() => { throw new Error('after failed') })
      it('passes first', () => {})
    })
    describe('hook with a timeout', () => {
      beforeEach(async () => { await sleep(200) }, { timeout: 10 })
      it('is cancelled', () => {})
    })
    void test; void before; void after; void afterEach
  },

  'describe-nesting' ({ describe, it, suite, test }) {
    describe('a', () => {
      describe('b', () => {
        it('c', () => {})
      })
      it('d', () => {})
    })
    suite('suite alias', () => { test('inside', () => {}) })
    describe('async body', async () => {
      it('declared before an await', () => {})
      await sleep(5)
    })
    describe('throwing body', () => {
      it('declared before the throw', () => {})
      throw new Error('body failed')
    })
    describe('name only', { concurrency: 1 }, () => { it('runs', () => {}) })
    describe(() => { it('anonymous', () => {}) })
  },

  only ({ test, describe, it }) {
    test('not marked', () => {})
    test.only('marked', () => {})
    describe('suite without only', () => { it('not marked either', () => {}) })
    describe.only('marked suite', () => { it('runs because the suite does', () => {}) })
    test('options only', { only: true }, () => {})
    test('runOnly in the body', { only: true }, async (t: any) => {
      t.runOnly(true)
      await t.test('skipped by runOnly', () => {})
      await t.test('kept', { only: true }, () => {})
    })
  },

  timeouts ({ test }) {
    test('times out', { timeout: 20 }, () => new Promise(() => {}))
    test('is quick enough', { timeout: 500 }, async () => { await sleep(5) })
    test('subtest times out', async (t: any) => {
      await t.test('inner', { timeout: 20 }, () => new Promise(() => {}))
    })
    test('infinite is none', { timeout: Infinity }, () => {})
    test('suite timeout reaches tests', async (t: any) => {
      await t.test('inherits', { timeout: 10 }, () => new Promise(() => {}))
    })
  },

  concurrency ({ test }) {
    test('parent', { concurrency: 2 }, async (t: any) => {
      const log: string[] = []
      const run = (name: string, ms: number) => t.test(name, async () => { log.push(`start ${name}`); await sleep(ms); log.push(`end ${name}`) })
      await Promise.all([run('a', 30), run('b', 5), run('c', 5)])
      t.diagnostic(log.join(','))
    })
    test('serial', { concurrency: 1 }, async (t: any) => {
      const log: string[] = []
      const run = (name: string, ms: number) => t.test(name, async () => { log.push(`start ${name}`); await sleep(ms); log.push(`end ${name}`) })
      await Promise.all([run('a', 20), run('b', 1)])
      t.diagnostic(log.join(','))
    })
    test('unlimited', { concurrency: true }, async (t: any) => {
      const log: string[] = []
      const run = (name: string, ms: number) => t.test(name, async () => { log.push(`start ${name}`); await sleep(ms); log.push(`end ${name}`) })
      await Promise.all([run('a', 20), run('b', 1), run('c', 1), run('d', 1)])
      t.diagnostic(log.join(','))
    })
  },

  plan ({ test }) {
    test('met', (t: any) => { t.plan(2); t.assert.ok(true); t.assert.strictEqual(1, 1) })
    test('too few', (t: any) => { t.plan(2); t.assert.ok(true) })
    test('too many', (t: any) => { t.plan(1); t.assert.ok(true); t.assert.ok(true) })
    test('counts subtests', async (t: any) => { t.plan(1); await t.test('sub', () => {}) })
    test('plan twice', (t: any) => { t.plan(1); t.plan(1) })
    test('waits for assertions', async (t: any) => {
      t.plan(2, { wait: true })
      setTimeout(() => { t.assert.ok(true); t.assert.ok(true) }, 10)
    })
    test('wait times out', async (t: any) => {
      t.plan(2, { wait: 20 })
      t.assert.ok(true)
    })
    test('plan option', { plan: 1 }, (t: any) => { t.assert.ok(true) })
  },

  signals ({ test }) {
    test('signal aborts with the test', async (t: any) => {
      const signal = t.signal
      await t.test('a subtest', () => {})
      t.diagnostic(`aborted during: ${signal.aborted}`)
    })
    test('an aborted outer signal cancels', { signal: AbortSignal.abort() }, () => {})
    test('timeout aborts the signal', { timeout: 15 }, async (t: any) => {
      t.signal.addEventListener('abort', () => {})
      await new Promise(() => {})
    })
  },

  'wait-for' ({ test }) {
    test('succeeds', async (t: any) => {
      let n = 0
      const value = await t.waitFor(() => { if (++n < 3) throw new Error('not yet'); return 'done' }, { interval: 5, timeout: 500 })
      t.diagnostic(`got ${value} after ${n}`)
    })
    test('times out', async (t: any) => {
      await t.waitFor(() => { throw new Error('never') }, { interval: 5, timeout: 30 })
    })
  },

  diagnostics ({ test }) {
    test('reports', (t: any) => { t.diagnostic('one'); t.diagnostic('two') })
    test('subtest diagnostic', async (t: any) => {
      await t.test('inner', (t2: any) => { t2.diagnostic('inner diagnostic') })
      t.diagnostic('outer diagnostic')
    })
  }
}
