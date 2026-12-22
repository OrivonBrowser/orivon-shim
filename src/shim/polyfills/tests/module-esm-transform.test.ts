// The rewrite of an ES module held to Node running the same text: each case is one where a name of an import is, or
// is not, that import, or where the text's shape decides whether an edit still parses the same. The cases follow those
// of Vite's `ssrTransform`, which rewrites a module for the same reason.

import { describe, expect, it } from 'vitest'
import { importSides } from '../../tests/support/import-sides.js'
import { EXPORT_DEFAULT, PARAMETERS, transformModule } from '../module-esm-transform.js'

const { compare } = importSides()

const DEP = "export const a = 'A'; export const b = 'B'; export function f () { return this === undefined ? 'f' : 'bound' }; export class K {}; export default 'D'; export const n = { m: () => 'm' }; export { a as 'str name' }"

const CASES: Record<string, string> = {
  shadowing: `import { a, b } from './dep.mjs'
function one (a) { return a }
function two () { var a = 2; return a }
function three () { { var a = 3 } return a }
const four = ({ a, x: b }) => [a, b]
const five = ([a, ...b]) => [a, b]
const six = (a = b) => a
function seven () { try { throw 1 } catch (a) { return a } }
function eight () { let out = []; for (let a = 0; a < 2; a++) out.push(a); for (const a of [7]) out.push(a); for (const a in { k: 1 }) out.push(a); return out }
function nine () { { const a = 9; return a } }
function ten () { switch (1) { case 1: let a = 10; return a } }
const eleven = class a { who () { return typeof a } }
function twelve () { class a {} return a.name }
function thirteen () { return a; function a () {} }
export default [a, b, one(1), two(), three(), four({ a: 1, x: 2 }), five([1, 2]), six(), six(0), seven(), eight(), nine(), ten(), new eleven().who(), twelve(), typeof thirteen(), a]`,
  shapes: `import d, { a, f, K, n } from './dep.mjs'
import * as ns from './dep.mjs'
import { 'str name' as s } from './dep.mjs'
const object = { a, d, f, [a]: a, x: a, a_: { a } }
class C extends K { static s = a; [a] = d; m () { return f() } static { this.t = a } }
const t = (strings) => typeof this
let out = []
out.push(a)
f()
;[a].forEach((x) => out.push(x))
out.push(f())
f
;(() => out.push(d))()
const call = f?.()
const made = new K()
label: for (;;) { break label }
const o2 = { a: 1 }
export default [object, C.s, C.t, new C()[a], new C().m(), out, call, made instanceof K, o2.a, n.m(), ns.f(), s, \`\${a}-\${f()}\`, f\`x\`]`,
  destructure: `import { a, b } from './dep.mjs'
const { a: x = a, ...rest } = { b }
const [y = b] = []
function g ({ a: z = a } = {}) { return z }
let w
;({ k: w = a } = {})
export const { p, q: r = b } = { p: a }
export let [u, v] = [a, b]
export default [x, rest, y, g(), w]`,
  exportDefaultFunction: "export default function () { return 'anon' }",
  exportDefaultAsync: 'export default async function named () {}\nexport const seen = typeof named',
  exportDefaultClass: 'export default class {}',
  exportDefaultArrow: 'export default () => 1',
  exportDefaultParenthesised: 'export default (1, 2)',
  exportDefaultNoSemicolon: "import { a } from './dep.mjs'\nexport default { a }\nexport const after = 1",
  noSemicolons: "import { a, f } from './dep.mjs'\nlet seen = []\nseen.push(a)\nf()\nexport class Z { x = a\n f = () => f() }\nseen.push(new Z().x)\nexport default seen",
  thisAndHashbang: '#!/usr/bin/env node\nexport default typeof this',
  reexports: "export { a, b as c, default as d, default } from './dep.mjs'; export * as ns from './dep.mjs'",
  starAndLocal: "export * from './dep.mjs'; export const a = 'mine'"
}

describe('a rewritten module', () => {
  it('means what its text means to Node', async () => {
    await compare({
      files: { 'dep.mjs': DEP, ...Object.fromEntries(Object.entries(CASES).map(([name, text]) => [`${name}.mjs`, text])) },
      body: `const out = {}
        const plain = (value) => typeof value === 'function' ? 'fn ' + value.name : value
        for (const name of ${JSON.stringify(Object.keys(CASES))}) {
          const m = await imp(at(name + '.mjs'))
          out[name] = Object.fromEntries(Object.keys(m).map((key) => [key, plain(m[key])]))
        }
        return out`
    })
  })

  it('keeps every line where it was', () => {
    for (const [name, text] of Object.entries(CASES)) {
      const lines = (value: string): number => value.split('\n').length
      // The prologue and the closing brace are the two the generator adds: the first shares line one, the last has its own.
      if (lines(transformModule(text).code) !== lines(text) + 1) throw new Error(`${name} moved a line`)
    }
  })
})

describe('an anonymous default function behind a comment that holds a parenthesis', () => {
  it.each([
    'export default function /* ( */ (a) { return a }',
    'export default async function // (\n (a) { return a }',
    'export default function * /* ( */ (a) { yield a }'
  ])('%s', (source) => {
    const { code } = transformModule(source)
    expect(() => new Function(`return ${code}`)).not.toThrow()
  })
})

describe('a long run of comments before what does not follow', () => {
  it.each([['export default', EXPORT_DEFAULT, 'export'], ['the parameters of a function', PARAMETERS, 'function']] as const)('is read once: %s', (_what, pattern, head) => {
    const started = Date.now()
    pattern.lastIndex = 0
    expect(pattern.exec(`${head}${'/**/'.repeat(12_500)}x`)).toBeNull()
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
