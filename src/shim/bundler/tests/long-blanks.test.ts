// The steps that read a module's text take the time of its length: a pattern with two parts that both take a blank tries every
// way to share out a long run of them, which is seconds for 40,000 and minutes for 200,000.

import { describe, expect, it } from 'vitest'
import { forkTargets } from '../child-modules.js'
import { fileUrlReads, isEsm, parameterBodies } from '../program-identity.js'

const STEPS: Record<string, (text: string) => unknown> = {
  isEsm: (text) => isEsm(text, '/app/a.js'),
  parameterBodies: (text) => parameterBodies(text, 'require'),
  fileUrlReads: (text) => fileUrlReads(text, text),
  forkTargets: (text) => forkTargets(`/* child_process 'worker_threads' 'pino' */${text}`, '/app/a.js', '/app')
}
const BEFORE = [
  '', 'import', 'import(', 'export', ';', '(require)', '(require):', '(require): a', '{ Worker', '{ Worker as', '{ Worker as T', '{ Worker as T }',
  '{ Worker as T } =', '{ Worker as T } = await', 'from', 'new Worker(', "join(__dirname, 'a'", 'fileURLToPath(', 'target: a ?'
]

describe.each(Object.keys(STEPS))('%s', (name) => {
  it.each([['blanks', ' '], ['new lines', '\n'], ['both', ' \n']])('of 200,000 %s, whatever stands before them', (_, part) => {
    const run = STEPS[name] as (text: string) => unknown
    const long = part.repeat(200_000 / part.length)
    const slow = BEFORE.map((before) => {
      const started = performance.now()
      run(`${before}${long}#`)
      return [before, performance.now() - started] as const
    }).filter(([, ms]) => ms > 1000)
    expect(slow).toEqual([])
  })
})

describe('the steps written without such a pattern', () => {
  it('read a return type on one line, and a body that follows', () => {
    const bodies = (text: string): unknown => parameterBodies(text, 'a')?.map(([from, to]) => text.slice(from, to))
    expect(bodies('f(a) { 1 }')).toEqual(['{ 1 }'])
    expect(bodies('(a): Map<b[]> | c => { 1 }')).toEqual(['{ 1 }'])
    expect(bodies('(a)\n  :\n  b\n  { 1 }')).toEqual(['{ 1 }'])
    expect(bodies('(a) => 1')).toBeUndefined()
    expect(bodies('x ? (a) : b\nif { 1 }')).toEqual([])
    expect(bodies('(a):{ 1 }')).toEqual([])
    expect(bodies('(a); { 1 }')).toEqual([])
  })

  it('know an import by where its statement begins', () => {
    const esm = (text: string): boolean => isEsm(text, '/app/a.js')
    for (const text of ['import a', '  import {a}', 'x;import * as a', 'x\n\n  export {a}', '}  export default 1', 'f(import.meta.url)']) expect(esm(text), text).toBe(true)
    for (const text of ['x import a', 'a.import {', 'import(1)', 'x\n  import(1)', 'important {', '']) expect(esm(text), text).toBe(false)
  })

  it('take the name Node\'s Worker is given, from an import, a require and among others', () => {
    const named = (text: string): number => forkTargets(`${text}\nnew T('./a.js')`, '/app/a.js', '/app').length
    for (const text of [
      "import { Worker as T } from 'node:worker_threads'", "import { parentPort, Worker as T, isMainThread } from 'worker_threads'",
      "const { Worker: T } = require('worker_threads')", "const {\n  threadId,\n  Worker : T\n} = await import('node:worker_threads')",
      "import { a } from 'node:worker_threads'\nimport { Worker as T } from 'node:worker_threads'"
    ]) expect(named(text), text).toBe(1)
    for (const text of ["import { MyWorker as T } from 'node:worker_threads'", "import { Worker as T } from './other.js'", "import { Worker as T } from './other.js'\nimport { a } from 'node:worker_threads'"]) expect(named(text), text).toBe(0)
  })
})
