// A program that keeps a `vm.Script` runs it thousands of times: its text is parsed and rewritten at the first run.

import { expect, it, vi } from 'vitest'
import { transform } from '../../bundler/context-transform.js'
import { createContext } from '../../polyfills/vm-context.js'
import { Script } from '../../polyfills/vm-script.js'

vi.mock(import('../../bundler/context-transform.js'), async (original) => {
  const module = await original()
  return { ...module, transform: vi.fn(module.transform) }
})

it('rewrites a script once for each way it is run, however often it runs', async () => {
  const script = new Script('async function later (v) { await 0; return v }\nlater(1)')
  const context = createContext({})
  const answers: unknown[] = []
  for (let i = 0; i < 5; i++) {
    answers.push(await script.runInThisContext(), await script.runInContext(context))
    answers.push(await script.runInThisContext({ timeout: 1000 }), await script.runInContext(context, { timeout: 1000 }))
  }
  delete (globalThis as { later?: unknown }).later
  expect(answers).toEqual(Array(20).fill(1))
  const texts = vi.mocked(transform).mock.calls.map(([text]) => text)
  expect(texts.length).toBeGreaterThan(0)
  expect(new Set(texts).size).toBe(texts.length)
})
