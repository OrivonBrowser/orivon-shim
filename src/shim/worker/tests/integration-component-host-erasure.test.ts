// What the host document does with an erasure that is early or slow: one asked before the background instance said it is ready leaves no start unsettled, and the batches of a Clear that a slow
// component forgets one after the other are each given the time an erasure may take, not one window between them.
import { describe, expect, it } from 'vitest'
import type { OrivonUse } from '../../../contracts/standards.js'
import { ERASE_MS, createComponentHost } from '../integration-component-host.js'
import type { ComponentWorker } from '../integration-component-host.js'
import type { FromComponent, ToComponent } from '../integration-component-protocol.js'

class FakeWorker implements ComponentWorker {
  onmessage: ComponentWorker['onmessage'] = null
  onerror: ComponentWorker['onerror'] = null
  onmessageerror: ComponentWorker['onmessageerror'] = null
  posted: ToComponent[] = []
  terminated = false
  postMessage (message: ToComponent): void { this.posted.push(message) }
  terminate (): void { this.terminated = true }
  emit (message: FromComponent): void { this.onmessage?.({ data: message }) }
  erasures (): Array<Extract<ToComponent, { type: 'component-forget' | 'component-clear' }>> { return this.posted.filter((message): message is Extract<ToComponent, { type: 'component-forget' | 'component-clear' }> => message.type === 'component-forget' || message.type === 'component-clear') }
}

const settled = async (): Promise<void> => { for (let turn = 0; turn < 12; turn += 1) await Promise.resolve() }

/** A host on a clock the test moves: a timer fires when `advance` passes its time, and a cleared one never does. */
function rig (): { workers: FakeWorker[], host: ReturnType<typeof createComponentHost>, advance: (ms: number) => Promise<void> } {
  const workers: FakeWorker[] = []
  const timers: Array<{ callback: () => void, due: number, cleared: boolean, fired: boolean }> = []
  const clock = { now: 1000 }
  const host = createComponentHost({
    createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker },
    start: { glue: 'https://x.example/g.js', base: 'https://x.example/' },
    use: (async () => null) as unknown as OrivonUse,
    now: () => clock.now,
    setTimer: (callback, ms) => { const timer = { callback, due: clock.now + ms, cleared: false, fired: false }; timers.push(timer); return timer },
    clearTimer: (timer) => { (timer as { cleared: boolean }).cleared = true }
  })
  const advance = async (ms: number): Promise<void> => {
    clock.now += ms
    for (const timer of [...timers].sort((a, b) => a.due - b.due)) {
      if (timer.cleared || timer.fired || timer.due > clock.now) continue
      timer.fired = true
      timer.callback()
    }
    await settled()
  }
  return { workers, host, advance }
}

describe('an erasure asked before the background instance said it is ready', () => {
  it('stops that instance and settles the start that was waiting for it, so nothing is left unsettled', async () => {
    const { workers, host } = rig()
    const ended: unknown[] = []
    host.background.onEnded((failure, by) => { ended.push([failure, by]) })
    let start: boolean | undefined
    void host.background.start().then((runs) => { start = runs })
    await settled()
    expect(workers).toHaveLength(1)
    expect(start).toBeUndefined()
    const told = host.forget(['p1'])
    await settled()
    // The Worker that serves calls is the second one; once it is ready the erasure stops the instance that never was.
    workers[1]!.emit({ type: 'component-ready', background: false })
    await settled()
    expect(workers[0]!.terminated).toBe(true)
    expect(start).toBe(false)
    workers[1]!.emit({ type: 'component-erased', id: workers[1]!.erasures()[0]!.id, outcome: 'done' })
    await settled()
    expect(await told).toBe('done')
    expect(ended).toEqual([[undefined, 'erasure']])
  })

  it('settles the start of an instance that was stopped before it was ready, whoever stopped it', async () => {
    const { workers, host } = rig()
    let start: boolean | undefined
    void host.background.start().then((runs) => { start = runs })
    await settled()
    host.background.stop()
    await settled()
    expect(workers[0]!.terminated).toBe(true)
    expect(start).toBe(false)
  })
})

describe('the batches of a Clear told to a component that forgets slowly', () => {
  const BATCHES = 64
  const EACH_MS = 1000

  it('are each given the time an erasure may take, once it is the one in the component, not one window for all of them', async () => {
    const { workers, host, advance } = rig()
    // The browser asks every batch at once, as a Clear does; the component takes a second for each.
    const told = Array.from({ length: BATCHES }, (_, at) => host.forget([`stamp-${String(at)}`]))
    const outcomes = told.map((each) => each.then((outcome) => outcome, (error: Error) => (error as { code?: string }).code))
    await settled()
    workers[0]!.emit({ type: 'component-ready', background: false })
    await settled()
    for (let at = 0; at < BATCHES; at += 1) {
      await advance(EACH_MS)
      const worker = workers[workers.length - 1]!
      const asked = worker.erasures().at(-1)
      expect(asked, `batch ${String(at)} was asked of the component`).toBeDefined()
      worker.emit({ type: 'component-erased', id: asked!.id, outcome: 'done' })
      await settled()
    }
    // 64 seconds in all: longer than one window of `ERASE_MS`, shorter than each batch's own.
    expect(BATCHES * EACH_MS).toBeGreaterThan(ERASE_MS)
    expect(await Promise.all(outcomes)).toEqual(Array.from({ length: BATCHES }, () => 'done'))
    expect(workers).toHaveLength(1)
  })

  it('still ends the one in the component that outlives its own time, and gives the one behind it its own time in a fresh Worker', async () => {
    const { workers, host, advance } = rig()
    const outcomes: Array<string | undefined> = []
    const track = (each: Promise<unknown>): void => { void each.then((outcome) => { outcomes.push(String(outcome)) }, (error: Error) => { outcomes.push((error as { code?: string }).code) }) }
    track(host.forget(['a']))
    track(host.forget(['b']))
    await settled()
    workers[0]!.emit({ type: 'component-ready', background: false })
    await settled()
    await advance(ERASE_MS + 1)
    expect(workers[0]!.terminated).toBe(true)
    expect(outcomes).toEqual(['timeout'])
    workers[1]!.emit({ type: 'component-ready', background: false })
    await settled()
    expect(workers[1]!.erasures()).toHaveLength(1)
    await advance(ERASE_MS - 1)
    expect(outcomes).toEqual(['timeout'])
    await advance(2)
    expect(outcomes).toEqual(['timeout', 'timeout'])
  })

  it('ends a batch that waits behind a call that never ends, once nothing before it has settled for the time an erasure may take', async () => {
    const { workers, host, advance } = rig()
    const outcomes: Array<string | undefined> = []
    const never = host.call('C', 'add', [1], { depth: 0, deadlineAt: Number.POSITIVE_INFINITY, signal: new AbortController().signal, use: (async () => null) as unknown as OrivonUse, progress: () => {} })
    never.catch(() => {})
    void host.forget(['a']).then(() => { outcomes.push('done') }, (error: Error) => { outcomes.push((error as { code?: string }).code) })
    await settled()
    workers[0]!.emit({ type: 'component-ready', background: false })
    await settled()
    await advance(ERASE_MS - 1)
    expect(outcomes).toEqual([])
    await advance(2)
    expect(outcomes).toEqual(['timeout'])
  })
})
