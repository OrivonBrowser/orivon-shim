// Runs each program and answers its whole ordered trace, which holds the store at every point and shows any microtask
// added or moved. The macrotask pump is foreign code: it must never see a store.

export async function traces (AsyncLocalStorage, programs) {
  const out = []
  for (const make of programs) {
    const als = new AsyncLocalStorage()
    const trace = []
    const queue = []
    let n = 0
    let foreign = 0
    const P = (k) => { if (trace.length < 6000) trace.push(k + ':' + als.getStore()) }
    const V = (v) => trace.push('=' + (typeof v))
    const macro = () => new Promise((r) => { queue.push(r) })
    const T = () => ({ then (r) { P('T' + ++n); r(5) } })
    const start = make(als, P, V, macro, T)
    let ended = false
    start().then(() => { ended = true }, () => { ended = true })
    const port = new MessageChannel()
    let heard
    port.port1.onmessage = () => { if (als.getStore() !== undefined) foreign++; heard() }
    let turns = 0
    while (turns++ < 400 && (!ended || queue.length > 0)) {
      await new Promise((r) => { heard = r; port.port2.postMessage(0) })
      if (queue.length > 0) queue.shift()(0)
    }
    port.port1.close()
    out.push([trace.join(' '), foreign, ended])
  }
  return out
}
