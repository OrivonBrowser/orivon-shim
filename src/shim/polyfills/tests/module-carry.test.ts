// A file loaded at run time keeps the async context across its `await`s, as a built one does.

import { AsyncLocalStorage } from '../async-hooks.js'
import { expect, it } from 'vitest'
import { carried } from '../module-carry.js'
import { transformModule } from '../module-esm-transform.js'

it('rewrites a run-time file so that the store follows an await', async () => {
  const code = 'return async () => { await null; return store.getStore() }'
  const rewritten = carried(code)
  expect(rewritten).not.toBe(code)
  const store = new AsyncLocalStorage<string>()
  // eslint-disable-next-line no-new-func
  const read = new Function('store', rewritten)(store) as () => Promise<string | undefined>
  expect(await store.run('mine', read)).toBe('mine')
})

it('leaves a file with nothing to carry, and one the engine is to reject, as they are', () => {
  expect(carried('module.exports = 1')).toBe('module.exports = 1')
  expect(carried('await (')).toBe('await (')
})

it('leaves an ES module with a top-level await one the loader still links', () => {
  const rewritten = carried("import x from 'y'\nawait x\nexport const a = async () => { await x }\n")
  expect(() => transformModule(rewritten)).not.toThrow()
})
