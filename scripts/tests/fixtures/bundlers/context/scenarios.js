// A program that reads the store at each point Node carries it. `ALS` is AsyncLocalStorage; the answer is compared whole
// with what Node answers for the same program, so the order of microtasks is one of its points.
export default async function (ALS) {
  const als = new ALS(); const als2 = new ALS(); const g = () => als.getStore(); const log = {}
  const put = (k, v = g()) => { (log[k] ??= []).push(v ?? null) }
  const macro = () => new Promise((r) => setTimeout(r, 0))
  const thenable = (k, v = 1) => ({ then (r) { put(k); r(v) } })
  const inside = (name, fn) => als.run(name, fn)

  await inside('A', async () => {
    put('await resolved'); await 0; put('await resolved'); await macro(); put('await resolved')
    try { await Promise.reject(new Error('x')) } catch { put('await rejected') } finally { put('finally') }
    try { try { await macro(); throw new Error('y') } finally { put('finally on a throw') } } catch (e) { put('catch after finally') }
    try { await Promise.reject(1) } catch { await 0; put('await in catch') } finally { await 0; put('await in finally') }
    put('nested', await (async () => { await macro(); return [g(), await inside('B', async () => { await macro(); return g() }), g()] })())
    put('after nested')
    await Promise.resolve().then(() => put('then')).then(() => macro()).then(() => put('then 2'))
    await Promise.reject(1).catch(() => put('catch()')).finally(() => put('finally()'))
    await Promise.reject(1).then(() => {}, () => put('then rejected'))
    await Promise.all([macro().then(() => put('all')), (async () => { await macro(); put('all async') })()]); put('after all')
    await Promise.allSettled([Promise.reject(1), macro()]); put('after allSettled')
    await Promise.race([macro(), new Promise(() => {})]); put('after race')
    await Promise.any([Promise.reject(1), macro()]); put('after any')
    const arrow = async (x) => await x; put('arrow', await arrow(5)); put('after arrow')
    const nestedAwait = async (f) => (await (await f)()) + (await 1); put('nested await', await nestedAwait(async () => { await 0; put('in nested await'); return 1 })); put('after nested await')
    class C { static async s () { await 0; put('static method') } async m () { await 0; put('method') } #p = async () => { await 0; put('private field') }; async q () { await this.#p() } }
    await C.s(); await new C().m(); await new C().q()
    const o = { async m () { await 0; put('object method') }, async * g () { yield g(); await 0; yield g() } }; await o.m(); for await (const v of o.g()) put('object generator', v)
  }); put('outside after run')

  // thenables
  await inside('A', async () => { await thenable('await thenable'); put('after await thenable') })
  await inside('A', () => (async () => thenable('return thenable'))())
  await inside('A', () => (async () => { return thenable('return thenable block') })())
  await inside('A', () => Promise.resolve(thenable('Promise.resolve(thenable)')))
  await inside('A', () => new Promise((resolve) => resolve(thenable('resolve(thenable)'))))
  await inside('A', () => Promise.all([thenable('Promise.all thenable')]))
  await inside('A', () => Promise.resolve(0).then(() => thenable('then returns thenable')))

  // enterWith
  { const f = async () => { await als.enterWith('E'); put('enterWith in the awaited expression'); await 0; put('enterWith in the awaited expression') }; await inside('Z', async () => { await f(); put('caller of enterWith') }) }
  { const f = async () => { await 0; als.enterWith('S'); await 0; put('enterWith later') }; await inside('Z', async () => { await f(); put('caller of enterWith later') }) }
  await inside('Z', async () => { await 0; try { als.enterWith('T'); throw 1 } catch { put('catch after a synchronous throw') } })
  await inside('A', async () => { try { await inside('B', () => Promise.reject(1)) } catch { put('catch after another flow rejected') } })
  { let r; const q = inside('A', () => new Promise((x) => { r = x })); const c = inside('B', () => q.then(() => put('then called in B, settled in C'))); inside('C', () => r()); await c }
  await inside('A', async () => als2.run('two', async () => { await macro(); put('two storages', [g(), als2.getStore()]) }))
  await inside('A', async () => { await als.exit(async () => { await macro(); put('exit') }); put('after exit') })
  { const f = inside('A', () => ALS.bind(() => put('bind'))); const snap = inside('A', () => ALS.snapshot()); await macro(); f(); snap(() => put('snapshot')) }

  // async generators
  { const gen = inside('MADE', () => (async function * () { put('gen'); yield 1; put('gen'); await 0; put('gen'); yield 2; put('gen'); try { yield 3 } finally { put('gen return') } })())
    await inside('N1', () => gen.next()); await inside('N2', () => gen.next()); await inside('N3', () => gen.next()); await inside('N4', () => gen.return()) }
  { const gen = (async function * () { put('gen queued'); yield 1; put('gen queued'); yield 2; put('gen queued'); await macro(); put('gen queued') })()
    await Promise.all([inside('N1', () => gen.next()), inside('N2', () => gen.next()), inside('N3', () => gen.next())]) }
  { const gen = (async function * () { try { yield 1 } catch { put('gen.throw()') } try { yield Promise.reject(1) } catch { put('rejected yield') } })()
    await inside('N1', () => gen.next()); await inside('N2', async () => { const p = gen.throw(1); put('the caller of throw()'); await p }) }
  { const inner = async function * () { put('inner'); yield 1; put('inner'); await 0; yield 2; put('inner'); return 'v' }; const gen = (async function * () { await 0; const v = yield * inner(); put('after yield*'); put('yield* value', v); yield * [7, Promise.resolve(8)]; put('after yield* of an array') })()
    for (let i = 1; i <= 5; i++) put('yield* values', (await inside('N' + i, () => gen.next())).value) }
  await inside('A', async () => {
    const src = async function * () { try { put('source'); yield 1; await macro(); put('source'); yield 2; yield 3 } finally { await 0; put('source finally') } }
    for await (const v of src()) { put('for await', [v, g()]); await 0; put('for await', [v, g()]) } put('after for await')
    for await (const v of src()) { if (v === 2) break; put('for await break', [v, g()]) } put('after break')
    outer: for (const n of [1, 2]) for await (const v of src()) { if (v === 1) continue outer; put('never', v) } put('after continue outer')
    lab: for await (const v of src()) { for (;;) { if (v < 3) continue lab; break lab } } put('after labels')
    try { for await (const v of src()) throw v } catch (e) { put('catch of a loop', [e, g()]) }
    put('return from a loop', await (async () => { for await (const v of src()) return v; })()); put('after return from a loop')
    const it = { [Symbol.asyncIterator] () { let i = 0; return { next: async () => ({ done: i++ > 1, value: i }) } } }; for await (const v of it) if (v) put('custom iterator', [v, g()]); put('after custom iterator')
    for await (const v of [Promise.resolve(1), 2, thenable('thenable in a loop', 3)]) put('for await over an array', [v, g()])
    try { for await (const v of [Promise.reject(9)]) put('never', v) } catch (e) { put('for await rejected', [e, g()]) }
    if (g() === 'A') for await (const v of [1]) put('unbraced', v); else put('never')
  })
  { const f = async () => { for await (const x of (0, [1])) await x }; await inside('A', f); put('outside after a loop') }

  // two flows interleaved, and what starts later from outside
  const flow = (name, gap) => inside(name, async () => { for (let i = 0; i < 4; i++) { await (i % 2 ? 0 : new Promise((r) => setTimeout(r, gap))); put('flow ' + name); try { if (i === 2) await Promise.reject(1) } catch { put('flow ' + name) } } })
  const channel = new MessageChannel(); const target = new EventTarget(); const heard = []
  channel.port1.onmessage = () => { heard.push(g() ?? null); target.dispatchEvent(new Event('x')) }
  target.addEventListener('x', () => heard.push(g() ?? null))
  const poke = async () => { for (let i = 0; i < 8; i++) { channel.port2.postMessage(1); await new Promise((r) => setTimeout(r, 1)) } }
  await Promise.all([flow('one', 1), flow('two', 1), flow('three', 2), poke()]); put('after interleaving')
  channel.port1.close(); put('events heard', heard.every((v) => v === null) ? 'none carried a store' : heard)

  // the order of microtasks is what the code without the transform has
  const order = []; const step = async (n) => { order.push(n + 1); await 0; order.push(n + 2); await Promise.resolve(); order.push(n + 3); try { await Promise.reject(1) } catch { order.push(n + 4) } finally { order.push(n + 5) } return n }
  const gens = async (n) => { for await (const v of (async function * () { yield n; yield Promise.resolve(n + 1); yield * [n + 2] })()) order.push(v); for await (const v of [1, Promise.resolve(2)]) order.push(n + v) }
  const count = async () => { for (let i = 0; i < 40; i++) { await null; order.push('t' + i) } }
  await inside('A', () => Promise.all([step(10), count(), gens(20), step(30), gens(40), (async () => thenable('x'))().then(() => order.push('th'))])); put('order', order.join(' '))
  put('kind', [Object.prototype.toString.call(flow), Object.prototype.toString.call(async () => {}), step.length, step.name, gens.name])
  return log
}
