// Random programs over a wide grammar: every form an async function can take, and what runs around its suspensions.
// context-wide-fuzz.test.ts runs each as it is written and as the transform writes it. In the text built below, `~` is
// a place where any blank may stand, a newline and a comment among them.

const BLANKS = [' ', ' ', ' ', '\n', ' /* => ) ( , */ ', ' // ) => }\n', '\n\n  ']
const BLANK = '(?:\\s|\\/\\*[^*]*\\*\\/|\\/\\/[^\\n]*\\n)'

/** The body of a function that is given the names wide-harness.mjs lists, and answers a function to start. */
export function program (seed) {
  let x = (seed * 2654435761 % 4294967296) || 1
  const rnd = (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
  let id = 0
  const I = () => ++id
  const pick = (list) => list[rnd(list.length)]()
  const value = () => pick([() => `L(${I()})`, () => 'macro()', () => `T(${I()})`, () => `TG(${I()})`, () => `Promise.resolve(L(${I()}))`, () => `Sub.resolve(${I()})`,
    () => `Promise.reject(${I()})`, () => `new Sub((r)=>r(${I()}))`, () => `O(${I()})`, () => `TT(${I()})`, () => '1', () => `Fake(${I()})`])
  const iterable = (d, c) => pick([() => `[${E(d, c)},~T(${I()}),~macro()]`, () => `SI(${I()})`, () => `AI(${I()})`, () => 'g0()', () => `g1(${E(d, c)})`, () => 'new Set([1,~2])', () => `NR(${I()})`, () => `BI(${I()})`])
  const inside = { async: true }

  function E (d, c) {
    if (d <= 0) return value()
    const e = () => E(d - 1, c)
    const all = [value, value,
      () => `[${e()},~${e()}]`, () => `({a:~${e()},~...${e()}})`, () => `(${e()})?.a`, () => `(${e()},~${e()})`, () => `(${e()}~?~${e()}~:~${e()})`, () => `(${e()}~??~${e()})`,
      () => `tag\`x\${${e()}}y\${${e()}}\``, () => `new Promise(~(r,~j)~=>~r(${E(d - 1, {})}))`, () => `new Promise((r,~j)~=>~{~${rnd(2) ? `throw~${I()}` : `j(L(${I()}))`}})`,
      () => `new Promise(~(L(${I()}),~(r)~=>~r(${E(d - 1, {})})))`, () => `(()~=>~{}~)(${e()})`,
      () => `f${rnd(4)}(${e()})`, () => `(async~(x~=~L(${I()}))~=>~${E(d - 1, inside)})(~)`, () => `(async~function~nm(a,~{~b~=~L(${I()})}~=~{})~{${B(d - 1, { async: true, fn: true })}}).call(OB,~${e()})`,
      () => `(async~()~=>~(${E(d - 1, inside)},~${E(d - 1, inside)}))()`, () => `(async~()~=>~({z:~${E(d - 1, inside)}}))()`,
      () => `als.run('r${I()}',~async~()~=>~{${B(d - 1, inside)}})`, () => `als.run('s${I()}',~()~=>~${E(d - 1, {})})`,
      () => `Promise.all([${e()},~${e()}])`, () => `Promise.resolve(${e()}).then(~(v)~=>~${E(d - 1, {})})`, () => `Promise.reject(${I()}).catch((v)~=>~${E(d - 1, {})})`,
      // A finally callback that answers a thenable: its `then` runs with no store, so it answers none here.
      () => `Promise.resolve(1).finally(()~=>~L(${I()}))`,
      () => `(v.x~=~${e()})`, () => `(v[${e()}]~=~${e()})`, () => `(v.x~+=~${e()})`, () => `(v.n~??=~${e()})`, () => `OB.m(${e()})`, () => `OB?.["m"]?.(${e()})`,
      () => `g${rnd(2)}(${e()}).next(${e()})`, () => `G(g${rnd(2)}(),~${rnd(5)},~${rnd(5)},~${rnd(5)})`, () => `H(g${rnd(2)}(),~${rnd(20)},~${rnd(20)},~${rnd(20)},~${rnd(20)})`,
      () => `(new~K(${e()})).go(${e()})`, () => `K.st(${e()})`, () => `(await_=>~await_)(${e()})`,
      () => `(()~=>~{${B(d - 1, {})}})()`, () => `!${e()}`, () => `typeof~${e()}`,
      () => `(class~{~static~[${e()}]~=~${E(d - 1, {})};~static~{~v.s~=~${E(d - 1, {})}~}~q~=~async~()~=>~${rnd(2) ? `{~return ${E(d - 1, inside)}~}\n[${e()}]` : `${E(d - 1, inside)}\nm`}()~{}~})`
    ]
    if (c.async) all.push(...Array(8).fill(() => `(await~${e()})`), () => `(await~${e()}).x`, () => `(await~${e()})?.a?.b`, () => `await_(await~${e()},~await~${e()})`, () => `(await~(${e()},~${e()}))`, () => `[await~${e()},~await~${e()}]`, () => `(await~await~${e()})`, () => `typeof~await~${e()}`)
    if (c.gen) all.push(...Array(3).fill(() => `(yield ${e()})`), () => '(yield)', () => `(yield*~${iterable(d - 1, c)})`, () => '[yield,~yield]', () => '(yield yield)')
    if (c.fn) all.push(() => 'arguments.length', () => 'typeof~this', () => 'new.target')
    return pick(all)
  }

  const pattern = () => pick([() => 'const~q~=~', () => `const~[q~=~L(${I()})]~=~`, () => `const~{a:~q~=~L(${I()}),~...rest}~=~`, () => 'let~[,~q]~=~'])

  function S (d, c) {
    if (d <= 0) return pick([() => `L(${I()});`, () => c.async ? `await~${value()};` : `L(${I()});`, () => c.async ? `L(await~${value()})\n` : `L(${I()})\n`])
    const e = () => E(d - 1, c)
    const b = () => B(d - 1, c)
    // One statement, where a declaration may not stand.
    const s = () => pick([() => S(0, c), () => S(0, c), () => `${e()}\n`, () => `throw ${e()};`, () => `if~(N())~return ${e()};`, () => `{~${S(d - 1, c)}~}`])
    const label = I()
    const all = [() => `${e()};`, () => `L(${e()});`, () => `L(${e()})\n`, () => `{~${pattern()}O(${e()},~${e()});~L(q)~}`,
      () => `if~(${e()})~${s()}~else~${s()}`, () => `if~(${e()})~{${b()}}`, () => `for~(let~i~=~0;~i~<~2;~i++)~{${b()}}`,
      () => `for~(const~q~of~${iterable(d - 1, c)})~{~L(q);~${b()}~${rnd(3) === 0 ? 'break' : ''}}`, () => `for~(const~q~of~O(${e()},~2))~${s()}`,
      () => `try~{${b()}}~catch~(er)~{~L(er);${b()}}`, () => `try~{${b()}}~catch~{${b()}}~finally~{${b()}}`, () => `try~{${b()}}~finally~{${b()}}`,
      () => `try~{~throw ${e()}~}~catch~({~a~=~${rnd(2) ? `L(${I()})` : e()},~[L("k${label}")]:~z~})~{L(${I()})}`,
      () => `throw ${e()};`, () => `if~(N()~>~0)~return ${e()};`, () => `return ${e()}\n`, () => `if~(N())~return ${e()},~${e()}\n`,
      () => `if~(N())~return ${e()}~?~1~:~()~=>~{}\n(L(${I()}));`, () => `const~w${label}~=~async~()~=>~N()~?~${E(d - 1, inside)}~:~()~=>~{}\n[1].map(()~=>~L(${I()}));`,
      () => `l${label}:~for~(const~i~of~[1,~2])~{~for~(const~k~of~[1,~2])~{~${b()}~if~(N())~continue l${label};~}~}`,
      () => `switch~(${e()})~{~case~${e()}:~${b()}~break;~default:~${b()}~}`, () => `do~${s()}~while~(N()~<~0);`, () => `var~vv~=~${e()};~L(typeof~vv);`,
      () => `{~using~us~=~D(${I()});~${b()}~}`, () => `{~using~us~=~D(${I()}),~ut~=~D(${I()})\n${b()}~using~uu~=~D(${I()});${b()}~}`, () => `void~${e()};`,
      () => `[v.a,~v.b~=~${e()}]~=~[${e()}];`, () => `({a:~v.a~=~${e()}}~=~O(${e()}));`, () => `queueMicrotask(()~=>~{~L(${I()});~});`
    ]
    if (c.async) {
      all.push(() => `for~await~(const~q~of~${iterable(d - 1, c)})~{~L(q);~${b()}~}`, () => `for~await~(const~q~of~${iterable(d - 1, c)})~${s()}`,
        () => `for~await~(const~q~of~(${iterable(d - 1, c)}))~{~L(q);~${rnd(2) ? 'break' : 'continue'}~}`, () => `for~await~(const~{~a~=~${e()}~}~of~${iterable(d - 1, c)})~{~L(a);~}`,
        () => `l${label}:~for~(const~i~of~[1,~2])~{~for~await~(const~k~of~${iterable(d - 1, c)})~{~${b()}~${rnd(2) ? 'continue' : 'break'} l${label};~}~}~L(${I()});`,
        () => `l${label}:~for~await~(LV(${I()}).z~of~${iterable(d - 1, c)})~{~for~(;;)~{~${b()}~${rnd(2) ? 'continue' : 'break'} l${label};~}~}~L(${I()});`,
        () => `await~${e()};`, () => `await~${e()}\n`, () => `L(await~${e()});`, () => `for~(let~i~=~await~${e()},~k~=~0;~k~<~2;~k++,~await~${e()})~${s()}`, () => `while~(await~(N()~<~2~?~1~:~0))~{${b()}~break~}`)
    }
    if (c.gen) all.push(() => `yield ${e()};`, () => 'yield\n', () => 'yield\n[v.p,~v.q]~=~[1,~2];', () => 'yield yield\n(L(0));', () => 'v.f~=~yield ()~=>~{}\n(L(0));', () => 'yield;', () => `yield*~${iterable(d - 1, c)};`, () => 'return yield;', () => 'if~(N())~return yield\n')
    return pick(all)
  }

  function B (d, c) {
    let out = ''
    for (let i = 0, n = 1 + rnd(3); i < n; i++) out += '~' + S(d, c)
    return out + '~'
  }

  const own = { async: true, fn: true }
  const generator = { async: true, gen: true, fn: true }
  const calls = () => `~${rnd(5)}`
  let text = [
    // Every call at once, and each some turns after the one before: `op % 4` says which call it is.
    "const G = async (g, ...ops) => { const ps = ops.map((o, i) => als.run('g' + i, () => o === 0 ? g.return(i) : o === 1 ? g.throw(i) : g.next(i))); for (const p of ps) { try { L((await p).value) } catch (e) { L('ge') } } }",
    "const H = async (g, ...ops) => { const ps = []; for (const [i, o] of ops.entries()) { ps.push(als.run('h' + i, () => o % 4 === 0 ? g.return(T(o)) : o % 4 === 1 ? g.return(i) : g.next(i)).then((r) => L(r.value), () => L('he'))); for (let t = o >> 2; t > 0; t--) await (t > 3 ? macro() : null) } await Promise.all(ps) }",
    `async~function*g0()~{~Q();${B(2, generator)}}`,
    `async~function~*~g1(p)~{~Q();~L(${I()});${B(2, generator)}}`,
    ...[0, 1, 2, 3].map((i) => `async~function~f${i}(a,~b)~{${rnd(4) === 0 ? "'use strict'~;" : ''}~Q();${B(2, own)}}`),
    `const~OB~=~{~a:~1,~async~m(p)~{~Q();${B(2, own)}},~async~*gg()~{~Q();${B(1, { async: true, gen: true })}}~};`,
    `class~K0~{~async~go(p)~{~Q();${B(1, own)}}~};`,
    `class~K~extends~K0~{~constructor(p)~{~super();~L(new.target~===~K)~}~#h~=~async~(z)~=>~${E(1, inside)};~async~go(p)~{~Q();~L(await~super.go(p));~return this.#h(p)~}~static~async~st(p)~{~Q();${B(1, own)}}~}`,
    `return () => Promise.allSettled([als.run('A',~()~=>~f0(1)),~als.run('B',~f1),~f2(3),~als.run('C',~()~=>~G(g1(5),${calls()},${calls()},${calls()},${calls()})),~f3.call(1)])`
  ].join('\n')
  const plain = rnd(3) === 0
  text = text.replace(/~/g, () => plain ? ' ' : BLANKS[rnd(BLANKS.length)])
  // Where a newline may not stand: before `=>`, after `throw`, and between `async` and what follows it.
  return text.replace(new RegExp(`(\\)|x|await_|p|v)(${BLANK}*)=>`, 'g'), '$1 =>')
    .replace(new RegExp(`\\basync(${BLANK}+)(?=[(\\w*])`, 'g'), 'async ')
    .replace(new RegExp(`\\bthrow(${BLANK}+)`, 'g'), 'throw ')
}
