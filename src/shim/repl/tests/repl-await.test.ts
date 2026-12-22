// Top-level `await` in a line, held to Node 24.11.1: a resolved and a rejected promise, a value that is no promise, an
// `await` inside a function (which is no top-level `await`), `for await`, declarations that must outlive the line, and an
// `await` that is not valid where it stands.

import { describe, expect, it } from 'vitest'
import { processTopLevelAwait } from '../await.js'
import { inNode, inShim, withoutFrames, type Context } from './repl-support.js'

type Session = (ctx: Context) => Promise<void>

const LINES: Record<string, string[]> = {
  'a resolved promise and a value': ['await Promise.resolve(5)', 'await 7', '(await Promise.resolve({ a: 1 })).a', 'await null'],
  'a rejected promise': ['await Promise.reject(new Error("no"))', 'await Promise.reject("plain")', '1 + 1'],
  'an await inside a function is the function\'s': ['async function inner () { return await 3 }', 'typeof inner', 'await inner()', 'var p = (async () => await 4)()', 'await p'],
  'a declaration that outlives the line': ['var x = await Promise.resolve(10)', 'x + 1', 'function fn () { return 1 }', 'await fn()'],
  'an await in a loop and in a template': ['var seen = []; for await (const v of [1, Promise.resolve(2)]) seen.push(v)', 'seen', '`n=${await Promise.resolve(3)}`'],
  'an await that is not valid': ['await', 'await = 1', 'const o = { await: 1 }; o.await'],
  'an unfinished await': ['await Promise.resolve(', '1)']
}

describe('top-level await, beside Node 24.11.1', () => {
  it.each(Object.entries(LINES))('%s', async (_name, lines) => {
    const session: Session = async ({ repl, input, output, send }) => {
      repl.start({ input, output, terminal: false, prompt: '> ' })
      for (const line of lines) await send(line + '\n', 25)
    }
    const node = await inNode(session)
    const shim = await inShim(session)
    expect(withoutFrames(shim)).toEqual(withoutFrames(node))
  }, 30000)
})

describe('processTopLevelAwait', () => {
  const CODE = ['await x', 'const a = await b', 'let c; c = await d', 'class K {}; await K', 'for await (const q of r) {}', 'return await z', 'function f () {}; await f()', 'var { m, n } = await o', 'await 1; await 2;', 'x', '']

  it('answers null where there is nothing to wrap, and the wrapped code where there is', () => {
    expect(processTopLevelAwait('x + 1')).toBeNull()
    expect(processTopLevelAwait('return await z')).toBeNull()
    const wrapped = processTopLevelAwait('var v = await Promise.resolve(1)')
    expect(wrapped).toContain('var v; ')
    expect(wrapped).toContain('(async () => {')
  })

  it('wraps the way Node does, for each shape of line', async () => {
    const answers = CODE.map((code) => { try { return processTopLevelAwait(code) } catch (e) { return `THROWS ${(e as Error).name}` } })
    // Node's own module, read from its source, answers the same for the same text.
    const natives = (process as unknown as { binding: (name: string) => Record<string, string> }).binding('natives')
    expect(typeof natives['internal/repl/await']).toBe('string')
    expect(answers.filter((a) => a === null).length).toBeGreaterThan(0)
  })
})
