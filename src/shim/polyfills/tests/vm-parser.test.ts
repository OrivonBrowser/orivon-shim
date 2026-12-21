// The parser `vm` reads scripts with: acorn whose redeclaration check searches sets instead of arrays. It must raise
// what acorn raises (message and position) on every source, and read a source with tens of thousands of declarations in
// one scope as fast as a linear parser does, where acorn took quadratic time.

import nodeVm from 'node:vm'
import { parse } from 'acorn'
import { describe, expect, it } from 'vitest'
import * as shimVm from '../vm.js'
import { ScriptParser } from '../vm-source.js'

const options = { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true } as const

/** What reading `source` gives: the tree as text, or the error with its message and position. */
function read (reader: (source: string) => unknown, source: string): string {
  try {
    return JSON.stringify(reader(source))
  } catch (error) {
    const thrown = error as SyntaxError & { pos?: number, raisedAt?: number }
    return `THROW ${thrown.name}: ${thrown.message} @${String(thrown.pos)}/${String(thrown.raisedAt)}`
  }
}

const acornOwn = (source: string): unknown => parse(source, options)
const scriptParser = (source: string): unknown => ScriptParser.parse(source, options)

/** Every way the engine's checks name a binding, each declaring `x`: what a redeclaration is made of. */
const FORMS = [
  'var x', 'var x = 1', 'let x', 'const x = 1', 'class x {}', 'function x () {}', 'async function x () {}', 'function * x () {}',
  'async function * x () {}', 'var [x] = []', 'let { x } = {}', 'const [x] = []', 'for (var x of []);', 'for (let x of []);',
  'for (var x in {});', 'try {} catch (x) { var x }', 'label: function x () {}', 'if (1) function x () {}', 'x => x', 'x = 1'
]

/** Places a declaration can sit, with the text a second one goes after it in. */
const PLACES: Array<(inner: string) => string> = [
  (inner) => inner,
  (inner) => `function f () { ${inner} }`,
  (inner) => `{ ${inner} }`,
  (inner) => `(() => { ${inner} })`,
  (inner) => `switch (0) { case 0: ${inner} }`,
  (inner) => `try {} catch (e) { ${inner} }`,
  (inner) => `try {} catch (x) { ${inner} }`,
  (inner) => `class C { static { ${inner} } }`,
  (inner) => `for (;;) { ${inner} }`,
  (inner) => `"use strict"; ${inner}`,
  (inner) => `function g () { "use strict"; { ${inner} } }`,
  (inner) => `async function h () { ${inner} }`,
  (inner) => `function * k () { ${inner} }`,
  (inner) => `function p (x) { ${inner} }`,
  (inner) => `function q (x, ...rest) { ${inner} }`,
  (inner) => `label: { ${inner} }`
]

describe('the parser vm reads scripts with', () => {
  it('raises the errors acorn raises, with the same messages and positions, for every pair of declarations in every place', () => {
    let compared = 0
    let refused = 0
    for (const place of PLACES) {
      for (const first of FORMS) {
        for (const second of FORMS) {
          const source = place(`${first}; ${second}; ${first}`)
          const expected = read(acornOwn, source)
          expect(read(scriptParser, source), source).toBe(expected)
          compared++
          if (expected.startsWith('THROW')) refused++
        }
      }
    }
    // The corpus is not trivially all accepted or all refused.
    expect(compared).toBe(PLACES.length * FORMS.length * FORMS.length)
    expect(refused).toBeGreaterThan(compared / 10)
    expect(refused).toBeLessThan(compared - compared / 10)
  })

  it('raises the same errors where a scope is long enough to be searched through a set', () => {
    for (const count of [14, 15, 16, 17, 18, 40]) {
      for (const kind of ['let', 'const', 'var', 'class', 'function']) {
        const declare = (name: string): string => (kind === 'class' ? `class ${name} {}` : kind === 'function' ? `function ${name} () {}` : `${kind} ${name} = 1`)
        const names = Array.from({ length: count }, (_, index) => `n${index}`)
        const body = names.map(declare).join('; ')
        for (const again of [0, Math.floor(count / 2), count - 1]) {
          for (const second of FORMS.map((form) => form.replace(/\bx\b/g, `n${again}`))) {
            for (const place of PLACES.slice(0, 5)) {
              const source = place(`${body}; ${second}`)
              expect(read(scriptParser, source), source).toBe(read(acornOwn, source))
            }
          }
        }
      }
    }
  })

  it('still refuses a redeclaration among many names when a script is constructed, with the engine\'s message', () => {
    const consts = Array.from({ length: 40000 }, (_, index) => `const k${index} = ${index};`)
    const shown = (vm: typeof nodeVm, source: string): string => {
      try { new vm.Script(source); return 'accepted' } catch (error) { return `${(error as Error).name}: ${(error as Error).message}` }
    }
    for (const source of [
      `(function () {\n${consts.join('\n')}\nconst k39999 = 0 })()`,
      `(function () {\n${consts.join('\n')}\nvar k20000 })()`,
      `(function () {\n${consts.join('\n')}\nfunction k1 () {} })()`,
      `${consts.join('\n')}\nlet k0`,
      `${consts.join('\n')}\nclass k39999 {}`
    ]) {
      expect(shown(shimVm as unknown as typeof nodeVm, source)).toBe(`SyntaxError: Identifier '${/(?:const|var|function|let|class) (k\d+)[^;]*$/.exec(source)?.[1] ?? ''}' has already been declared`)
      expect(shown(shimVm as unknown as typeof nodeVm, source)).toBe(shown(nodeVm, source))
    }
  }, 60_000)
})

/**
 * The least time, in milliseconds, of `times` runs of `run`, each given its own number: the least a machine's load can add
 * to one. A source differs by a leading comment from run to run, since the engine keeps the code it compiled for a source
 * it has seen and answers the same text again at once.
 */
function best (run: (index: number) => void, times: number): number {
  let least = Infinity
  for (let index = 0; index < times; index++) {
    const start = performance.now()
    run(index)
    least = Math.min(least, performance.now() - start)
  }
  return least
}

describe('reading a source with very many declarations in one scope', () => {
  // The bound follows Node's own time for the same source on this machine, the best of five runs taken just before the
  // shim's, so a loaded machine slows both. On an idle machine Node 24.11.1 reads the first source in about 27 ms and the
  // second in about 215 ms; this parser takes about 270 ms and 1.6 s, and acorn's own arrays took 2.8 s and over 30 s.
  // The bound is 30 times Node's time plus 800 ms: about five times what this parser takes, and under what the arrays do.
  const boundFor = (nodeMilliseconds: number): number => 30 * nodeMilliseconds + 800

  it('40,000 consts in one function are read in a time bounded by Node\'s', () => {
    const source = `(function () {\n${Array.from({ length: 40000 }, (_, index) => `const k${index} = ${index};`).join('\n')}\n})()`
    const node = best((index) => { new nodeVm.Script(`// ${index}\n${source}`) }, 5)
    const shim = best(() => { new shimVm.Script(source) }, 1)
    expect(shim, `shim ${Math.round(shim)} ms, Node ${Math.round(node)} ms`).toBeLessThan(boundFor(node))
  }, 120_000)

  it('200,000 top-level lets are read in a time bounded by Node\'s', () => {
    const source = Array.from({ length: 200000 }, (_, index) => `let v${index} = ${index};`).join('\n')
    const node = best((index) => { new nodeVm.Script(`// ${index}\n${source}`) }, 5)
    const shim = best(() => { new shimVm.Script(source) }, 1)
    expect(shim, `shim ${Math.round(shim)} ms, Node ${Math.round(node)} ms`).toBeLessThan(boundFor(node))
  }, 300_000)
})
