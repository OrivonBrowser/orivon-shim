// Runs the programs of wide-programs.mjs and answers what each did: every event, the microtask turn it fell in, and the
// store there. What the programs call is written to be nosy: thenables that throw or read twice, iterators with no
// return(), a promise of another class.

const NAMES = ['als', 'L', 'macro', 'T', 'TG', 'TT', 'Fake', 'Sub', 'O', 'SI', 'NR', 'BI', 'AI', 'D', 'LV', 'tag', 'N', 'await_', 'v', 'Q']

/** Turns counted from the start of each macrotask. */
const TURNS = 200

const macrotask = () => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel()
  port1.onmessage = () => { port1.close(); resolve() }
  port2.postMessage(0)
})

const show = (q, depth = 0) => {
  if (q === null) return 'null'
  if (typeof q === 'function') return 'fn'
  if (typeof q !== 'object') return String(q)
  if (q instanceof Error) return q.name
  if (Array.isArray(q)) return depth > 2 ? '[]' : `[${q.map((y) => show(y, depth + 1))}]`
  if (depth > 2) return '{}'
  return `{${Object.getPrototypeOf(q)?.constructor?.name}:${q instanceof Promise ? '' : Object.keys(q).filter((k) => k !== 'then').map((k) => `${k}=${show(q[k], depth + 1)}`)}}`
}

async function trace (AsyncLocalStorage, text) {
  const als = new AsyncLocalStorage()
  const log = []
  const queue = []
  let stopped = false
  let done = false
  let turn = 0
  let calls = 0
  let numbers = 0
  const over = () => { stopped = true; throw new Error('budget') }
  const L = (k, val = k) => {
    if (!stopped && log.length < 1500) log.push(`${turn} ${typeof k === 'number' ? k : show(k)} ${als.getStore()}`)
    if (log.length >= 1500) over()
    return val
  }
  const macro = () => new Promise((resolve) => queue.push(resolve))
  const given = {
    als, L, macro,
    T: (k) => ({ then (r) { L('T' + k); r(k) } }),
    TG: (k) => ({ get then () { L('get' + k); return (r, j) => { L('TG' + k); if (k % 3) r({ a: k }); else j(k); r(9) } } }),
    TT: (k) => ({ then () { L('TT' + k); throw k } }),
    Fake: (k) => ({ then: k }),
    Sub: class Sub extends Promise { then (a, b) { L('subthen'); return super.then(a, b) } },
    O: (a, b) => ({ a, b, * [Symbol.iterator] () { try { yield a; yield b } finally { L('oret') } } }),
    // Synchronous, with a `done` that is read; with no return(), and a next() that throws.
    SI: (k) => ({ [Symbol.iterator] () { let i = 0; return { next (q) { L(`si${k} ${show(q)}`); return { get done () { L('done'); return i > 2 }, value: i++ } }, return (q) { L('sr' + k); return { done: true, value: q } } } } }),
    BI: (k) => ({ [Symbol.iterator] () { let i = 0; return { next () { L('bi' + k); if (i > 0 && k % 3 === 0) throw k; return { done: i > 1, value: k % 4 === 0 && i === 1 ? Promise.reject(k) : i++ } } } } }),
    // Asynchronous, with no return(); and with every method, whose return() may answer nothing of the kind, or reject.
    NR: (k) => ({ [Symbol.asyncIterator] () { let i = 0; return { next () { L('nr' + k); if (i++ > 1) return { done: true, value: k }; if (k % 4 === 0) return Promise.reject(k); return Promise.resolve({ done: false, value: Promise.resolve(i) }) } } } }),
    AI: (k) => ({ [Symbol.asyncIterator] () { let i = 0; return {
      next (q) { L(`ai${k} ${show(q)}`); return macro().then(() => ({ done: i > 1, value: i++ })) },
      get return () { L('getreturn'); return (q) => { L(`ar${k} ${show(q)}`); return k % 5 === 0 ? 5 : k % 7 === 0 ? Promise.reject(k) : Promise.resolve({ done: true, value: q }) } },
      throw (q) { L('at' + k); return Promise.resolve({ done: k % 2 === 0, value: k }) }
    } } }),
    D: (k) => ({ [Symbol.dispose] () { L('dispose' + k) } }),
    LV: (k) => { L('lv' + k); return { set z (value) { L('set' + k) } } },
    tag: (s, ...values) => s.raw.join('|') + values.map((value) => show(value)),
    N: () => ++numbers > 60 ? over() : numbers % 3,
    await_: (...a) => a,
    v: {},
    Q: () => { if (++calls > 50) throw new Error('budget') }
  }
  // It never lets the microtask queue empty while it counts, so it starts again at each macrotask.
  const ticker = async () => { for (let i = 0; i < TURNS; i++) { await null; turn++ } }
  void ticker()
  try {
    const start = new Function(...NAMES, text)(...NAMES.map((name) => given[name]))
    void start().then((all) => { log.push('END ' + all.map((one) => one.status + show(one.value ?? one.reason))); done = true })
  } catch (error) {
    log.push('THROW ' + error.message)
    done = true
  }
  for (let i = 0; i < 400 && !(done && queue.length === 0); i++) {
    await macrotask()
    const next = queue.shift()
    if (next === undefined && !done && i > 5) break
    void ticker()
    next?.(1)
  }
  // Nobody's callback: a store here was left behind by a flow.
  if (als.getStore() !== undefined) log.push(`LEFT ${als.getStore()}`)
  stopped = true
  return log.join('\n')
}

export async function wideTraces (AsyncLocalStorage, texts) {
  const out = []
  for (const text of texts) out.push(await trace(AsyncLocalStorage, text))
  return out
}

// What a program sees lose its store, and nothing else: a `then` behind a getter, returned out of a `try` with a
// finally (reading it early would run the getter early), and a thenable handed to the return() of a generator that is
// not at a `yield`, which the engine awaits with no code of the generator's before it.
const LOST = /^(\d+ (?:get|TG)\d+ )\S+$|^(\d+ T\d+ )h\d$/

/** The first line where `made`, the trace of a rewritten program, says something else than the engine's own; undefined for none. */
export function firstDifference (engine, made) {
  const [expected, found] = [engine.split('\n'), made.split('\n')]
  const at = expected.findIndex((line, i) => line !== found[i] && line.replace(LOST, '$1$2undefined') !== found[i])
  if (at === -1 && expected.length === found.length) return undefined
  const line = at === -1 ? expected.length : at
  return `line ${line}: ${expected[line]} / ${found[line]}, after ${expected[line - 1]}`
}
