// What the REPL counts as an unfinished input, held to Node 24.11.1: 80 inputs, each typed alone into Node's REPL and into
// the page's, and what each left (a continuation prompt for an input that wants more, an error for one that never will)
// compared. Also `Recoverable` and `isValidSyntax`.

import { describe, expect, it } from 'vitest'
import nodeReplTyped from 'node:repl'
import { PassThrough } from 'node:stream'
import { inNode, inShim, withoutFrames, type Context } from './repl-support.js'

// The members of Node's module that its types leave out.
const nodeRepl = nodeReplTyped as typeof nodeReplTyped & { isValidSyntax: (code: string) => boolean, builtinModules: string[], _builtinLibs: string[] }

const INPUTS = [
  '{', '{ a: 1', '({', '(', '[', '[1,', 'function f () {', 'function f (', 'if (x) {', 'if (', 'for (;;) {', 'while (', 'try {', 'try { } catch (e) {', 'class A {', 'class A extends', 'let a =', 'var a =', 'const b', 'a +', 'a ||', '"abc', "'abc", '"abc\\', '`abc', '`abc ${', '`abc ${1}', '/* open', '/* a */ /*', '// line comment', '1 +', '1 *', 'x =>', '(a, b) =>', 'async () => {', 'async function g () {', 'function* h () {', 'switch (x) {', 'switch (x) { case 1:', 'do {', 'do { } while (', 'new', 'new Foo(', 'foo(', 'foo(1,', 'foo(1, 2', 'a.', 'a?.', 'a[', 'a[0', '2e', '0x', 'x = {', '/ab', '/ab/g.', 'return', 'throw', 'throw new', 'var', 'let', 'const', 'import', 'export', 'await', 'yield', 'typeof', 'void', 'delete', 'in', ')', '}', ']', '1 1', 'a b', 'var 1', '"a" "b"', '({ a: 1 })', '[1, 2]', 'function () {}', 'foo = [']

describe('which inputs want more, beside Node 24.11.1', () => {
  it('has 80 inputs', () => { expect(INPUTS).toHaveLength(80) })

  it('answers each input as Node does', async () => {
    // A REPL of its own for each input, all from one copy of the module.
    const sessions = (answers: string[]) => async ({ repl, wait }: Context): Promise<void> => {
      for (const code of INPUTS) {
        const [input, output] = [new PassThrough(), new PassThrough()]
        let out = ''
        output.on('data', (chunk: Buffer) => { out += String(chunk) })
        repl.start({ input, output, terminal: false, prompt: '> ' })
        try { input.write(code + '\n') } catch (error) { out += `WRITE THREW ${String(error)}` }
        await wait(8)
        answers.push(withoutFrames({ out, log: [] }).out)
      }
    }
    const [node, shim]: [string[], string[]] = [[], []]
    expect([(await inNode(sessions(node))).log, (await inShim(sessions(shim))).log]).toEqual([[], []])
    expect(node).toHaveLength(80)
    expect(INPUTS.map((code, index) => [code, shim[index]])).toEqual(INPUTS.map((code, index) => [code, node[index]]))
  }, 60_000)
})

describe('Recoverable and isValidSyntax', () => {
  it('Recoverable is a function that makes a SyntaxError holding the error it stands for', async () => {
    const shim = (await import('../repl.js')).default as unknown as typeof nodeRepl
    const inner = new SyntaxError('inner')
    const r = new shim.Recoverable(inner)
    const n = new nodeRepl.Recoverable(inner)
    expect([r instanceof SyntaxError, r instanceof Error, r.err === inner, typeof shim.Recoverable, shim.Recoverable.name, shim.Recoverable.length, Object.keys(r), Object.getPrototypeOf(shim.Recoverable) === SyntaxError])
      .toEqual([n instanceof SyntaxError, n instanceof Error, n.err === inner, typeof nodeRepl.Recoverable, nodeRepl.Recoverable.name, nodeRepl.Recoverable.length, Object.keys(n), Object.getPrototypeOf(nodeRepl.Recoverable) === SyntaxError])
  })

  it('isValidSyntax answers as Node does', async () => {
    const shim = (await import('../repl.js')).default as unknown as typeof nodeRepl
    const cases = ['1 + 1', '{ a: 1 }', 'var = 1', 'await x', '{', 'a ? b : c', 'x => x', '({', '@', 'let a = 1; let a = 2', '']
    expect(cases.map((c) => shim.isValidSyntax(c))).toEqual(cases.map((c) => nodeRepl.isValidSyntax(c)))
  })

  it('isValidSyntax answers as Node does on the 80 inputs and on inputs only the parser\'s version decides', async () => {
    const shim = (await import('../repl.js')).default as unknown as typeof nodeRepl
    // Node 24.11.1 vendors acorn 8.15.0, which accepts each of the first five and refuses the last two; later releases of the
    // parser refuse the first five, so the answer follows the version the package pins.
    const byVersion = [
      'class A extends B { constructor () { new super() } }', 'async (a)(b) => c', 'switch (x) { case 1: using y = z }', '() => {} ? 1 : 2', 'a => {} ** 2',
      '({ __proto__: 1, __proto__: 2 }).x', 'for (using of of []) ;'
    ]
    const cases = [...INPUTS, ...byVersion, '"use strict" in x; with (a) {}', 'x = 1']
    expect(cases.map((c) => shim.isValidSyntax(c))).toEqual(cases.map((c) => nodeRepl.isValidSyntax(c)))
    expect(byVersion.map((c) => shim.isValidSyntax(c))).toEqual([true, true, true, true, true, false, false])
  })

  it('the module has the names Node\'s has, with the same modes', async () => {
    const shim = (await import('../repl.js')).default as unknown as typeof nodeRepl
    expect(Object.keys(shim)).toEqual(Object.keys(nodeRepl))
    expect([typeof shim.REPL_MODE_SLOPPY, typeof shim.REPL_MODE_STRICT, String(shim.REPL_MODE_SLOPPY), String(shim.REPL_MODE_STRICT)]).toEqual([typeof nodeRepl.REPL_MODE_SLOPPY, typeof nodeRepl.REPL_MODE_STRICT, String(nodeRepl.REPL_MODE_SLOPPY), String(nodeRepl.REPL_MODE_STRICT)])
    expect(Object.getOwnPropertyDescriptor(shim, 'builtinModules')?.enumerable).toBe(false)
    expect(Object.getOwnPropertyDescriptor(shim, '_builtinLibs')?.enumerable).toBe(false)
    expect(shim.builtinModules).toBe(shim._builtinLibs)
    expect(shim.builtinModules.every((name) => name[0] !== '_' && !name.startsWith('node:'))).toBe(true)
  })
})
