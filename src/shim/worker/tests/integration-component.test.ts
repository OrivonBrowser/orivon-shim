import { describe, expect, it } from 'vitest'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { WasiTerminated } from '../../wasi/termination.js'
import { REACTOR_EXPORT } from '../../wasi-p2/run.js'
import { runIntegrationComponent } from '../integration-component.js'
import type { IntegrationParent } from '../integration-component.js'
import type { ComponentOutcome, ComponentStart, FromComponent, ToComponent } from '../integration-component-protocol.js'
import type { WitValue } from '../integration-value.js'
import { BASE, CODE, GLUE, START, bytes, componentDeps, integer, integers, text } from './support/component-logic.js'

/** A Worker's far end: the messages it posted, and a way to send it one. */
function rig (): { parent: IntegrationParent, posted: FromComponent[], send: (message: ToComponent) => void, next: (type: FromComponent['type']) => Promise<FromComponent> } {
  const posted: FromComponent[] = []
  const handlers: Array<(message: ToComponent) => void> = []
  const waiting: Array<{ type: string, resolve: (message: FromComponent) => void }> = []
  return {
    posted,
    parent: {
      post: (message) => {
        posted.push(message)
        const index = waiting.findIndex((candidate) => candidate.type === message.type)
        if (index >= 0) waiting.splice(index, 1)[0]!.resolve(message)
      },
      onMessage: (handler) => { handlers.push(handler) }
    },
    send: (message) => { handlers.forEach((handler) => { handler(message) }) },
    next: async (type) => {
      const found = posted.find((message) => message.type === type)
      return found ?? await new Promise((resolve) => { waiting.push({ type, resolve }) })
    }
  }
}

let nextId = 0
async function call (far: ReturnType<typeof rig>, fn: string, args: WitValue[], code = CODE): Promise<ComponentOutcome> {
  nextId += 1
  const id = nextId
  far.send({ type: 'component-call', id, code, function: fn, args, context: { id: 100 + id, depth: 0, remainingMs: 5000 } })
  for (;;) {
    const found = far.posted.find((message) => message.type === 'component-result' && message.id === id)
    if (found?.type === 'component-result') return found.outcome
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
  }
}

async function started (): Promise<ReturnType<typeof rig>> {
  const far = rig()
  void runIntegrationComponent(START, far.parent, componentDeps())
  const ready = await far.next('component-ready')
  expect(ready).toEqual({ type: 'component-ready', background: false })
  return far
}

/** The imports the Worker hands the glue's `instantiate`, taken before the component is instantiated. */
async function importsOf (far: ReturnType<typeof rig>): Promise<Record<string, Record<string, (...args: unknown[]) => unknown>>> {
  let taken: Record<string, Record<string, (...args: unknown[]) => unknown>> | undefined
  const deps = { ...componentDeps(), loadGlue: async () => async (_modules: unknown, imports: Record<string, unknown>) => { taken = imports as typeof taken; throw new Error('taken') } }
  void runIntegrationComponent(START, far.parent, deps as never)
  await far.next('component-failed')
  return taken as NonNullable<typeof taken>
}

describe('the uses import of the component\'s world', () => {
  it('carries the call a component makes, and hands it the answer or the refusal', async () => {
    const far = rig()
    const uses = (await importsOf(far))['orivon:integration/uses']!
    expect(Object.keys(uses)).toEqual(['call'])
    const answered = uses['call']!('ETH_0_1', 'signTransaction', [text('x')], 7n)
    const first = await far.next('component-uses')
    expect(first).toMatchObject({ type: 'component-uses', code: 'ETH_0_1', function: 'signTransaction', serving: 7 })
    far.send({ type: 'component-uses-reply', id: (first as { id: number }).id, outcome: { ok: true, value: text('signed') } })
    expect(await answered).toEqual(text('signed'))
    const refused = uses['call']!('ETH_0_1', 'signTransaction', [text('x')], undefined)
    const second = far.posted.filter((message) => message.type === 'component-uses')[1] ?? await far.next('component-uses')
    far.send({ type: 'component-uses-reply', id: (second as { id: number }).id, outcome: { ok: false, failure: 'denied' } })
    await expect(refused).rejects.toMatchObject({ payload: 'denied' })
  })
})

describe('the progress import of the component\'s world', () => {
  it('is handed to the component, so a component built against the world instantiates', async () => {
    const far = rig()
    const imports = await importsOf(far)
    expect(typeof imports['orivon:integration/progress']?.['report']).toBe('function')
  })

  it('posts the line with the id of the call the component names, and the fraction when it gave one', async () => {
    const far = rig()
    const report = (await importsOf(far))['orivon:integration/progress']!['report']!
    report(105n, '3 of 5 chunks', 0.6)
    report(105n, 'no fraction', undefined)
    expect(far.posted.filter((message) => message.type === 'component-progress')).toEqual([
      { type: 'component-progress', serving: 105, detail: '3 of 5 chunks', fraction: 0.6 },
      { type: 'component-progress', serving: 105, detail: 'no fraction' }
    ])
  })

  it('cuts a huge line before it crosses, and never throws, whatever the component hands over or whatever the far end does', async () => {
    const far = rig()
    const report = (await importsOf(far))['orivon:integration/progress']!['report']!
    report(1n, 'x'.repeat(100_000), 0.5)
    expect((far.posted.find((message) => message.type === 'component-progress') as { detail: string }).detail).toHaveLength(1024)
    for (const args of [[], [undefined, undefined, undefined], ['x', 5, {}], [1n, 7, 'y'], [Symbol('x'), Symbol('y'), 3n]]) expect(() => report(...args), JSON.stringify(args, (_key, value) => typeof value === 'bigint' ? Number(value) : typeof value === 'symbol' ? 'symbol' : value)).not.toThrow()
    const broken = rig()
    const reportBroken = (await importsOf({ ...broken, parent: { ...broken.parent, post: (message) => { if (message.type === 'component-progress') throw new Error('the port is gone'); broken.parent.post(message) } } }))['orivon:integration/progress']!['report']!
    expect(() => reportBroken(1n, 'a line')).not.toThrow()
  })
})

describe('the answer import of the component\'s world', () => {
  it('is handed to the component, so a component built against the world instantiates', async () => {
    const far = rig()
    const answer = (await importsOf(far))['orivon:integration/answer']
    expect(typeof answer?.['prove']).toBe('function')
    expect(typeof answer?.['unavailable']).toBe('function')
  })

  it('posts the mark with the id of the call the component names, and the block when it gave one', async () => {
    const far = rig()
    const prove = (await importsOf(far))['orivon:integration/answer']!['prove']!
    prove(105n, 19_000_000n)
    prove(105n, 0n)
    prove(105n, undefined)
    expect(far.posted.filter((message) => message.type === 'component-prove')).toEqual([
      { type: 'component-prove', serving: 105, block: 19_000_000 },
      { type: 'component-prove', serving: 105, block: 0 },
      { type: 'component-prove', serving: 105 }
    ])
  })

  it('sends nothing for a block the browser cannot read as a block number, and never throws', async () => {
    const far = rig()
    const prove = (await importsOf(far))['orivon:integration/answer']!['prove']!
    prove(1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n)
    prove(1n, -1n)
    expect(far.posted.filter((message) => message.type === 'component-prove')).toEqual([])
    for (const args of [[], [undefined, undefined], ['x', 'y'], [Symbol('x'), Symbol('y')]]) expect(() => prove(...args)).not.toThrow()
    const broken = rig()
    const proveBroken = (await importsOf({ ...broken, parent: { ...broken.parent, post: (message) => { if (message.type === 'component-prove') throw new Error('the port is gone'); broken.parent.post(message) } } }))['orivon:integration/answer']!['prove']!
    expect(() => proveBroken(1n, 5n)).not.toThrow()
  })

  it('posts the words with the id of the call, cuts a huge text, drops what is no text, and never throws', async () => {
    const far = rig()
    const unavailable = (await importsOf(far))['orivon:integration/answer']!['unavailable']!
    unavailable(7n, 'a sentence')
    unavailable(7n, 'x'.repeat(100_000))
    unavailable(7n, 5 as unknown as string)
    const posted = far.posted.filter((message) => message.type === 'component-unavailable') as Array<{ serving: number, words: string }>
    expect(posted.map((message) => [message.serving, message.words.length])).toEqual([[7, 10], [7, 2048]])
    const broken = rig()
    const unavailableBroken = (await importsOf({ ...broken, parent: { ...broken.parent, post: (message) => { if (message.type === 'component-unavailable') throw new Error('the port is gone'); broken.parent.post(message) } } }))['orivon:integration/answer']!['unavailable']!
    expect(() => unavailableBroken(1n, 'words')).not.toThrow()
  })
})

describe('the context a call hands the component', () => {
  /** A Worker whose component records the context its `call` is given, and answers nothing in particular. */
  async function recording (): Promise<{ far: ReturnType<typeof rig>, contexts: unknown[] }> {
    const contexts: unknown[] = []
    const provider = { call: async (_code: string, _fn: string, _args: unknown, context: unknown) => { contexts.push(context); return integer(1) } }
    const deps = { ...componentDeps(), loadGlue: async () => async () => ({ [REACTOR_EXPORT]: provider }) }
    const far = rig()
    void runIntegrationComponent(START, far.parent, deps as never)
    await far.next('component-ready')
    return { far, contexts }
  }
  const ask = async (far: ReturnType<typeof rig>, id: number, proof?: 'with' | 'only'): Promise<void> => {
    far.send({ type: 'component-call', id, code: CODE, function: 'add', args: [], context: { id: 100 + id, depth: 1, remainingMs: 5000, ...(proof === undefined ? {} : { proof }) } })
    while (!far.posted.some((message) => message.type === 'component-result' && message.id === id)) await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
  }

  it('carries the proof the caller asked for, as the world spells it, and nothing when it asked none', async () => {
    const { far, contexts } = await recording()
    await ask(far, 1, 'with')
    await ask(far, 2, 'only')
    await ask(far, 3)
    expect(contexts).toEqual([
      { id: 101n, depth: 1, remainingMs: 5000n, proof: 'with' },
      { id: 102n, depth: 1, remainingMs: 5000n, proof: 'only' },
      { id: 103n, depth: 1, remainingMs: 5000n }
    ])
  })
})

describe('the stamp in the call-context of the component\'s world', () => {
  /** A Worker whose component records the context its `call` is given. */
  async function recording (): Promise<{ far: ReturnType<typeof rig>, contexts: unknown[] }> {
    const contexts: unknown[] = []
    const provider = { call: async (_code: string, _fn: string, _args: unknown, context: unknown) => { contexts.push(context); return integer(1) } }
    const deps = { ...componentDeps(), loadGlue: async () => async () => ({ [REACTOR_EXPORT]: provider }) }
    const far = rig()
    void runIntegrationComponent(START, far.parent, deps as never)
    await far.next('component-ready')
    return { far, contexts }
  }
  const ask = async (far: ReturnType<typeof rig>, id: number, partition?: unknown): Promise<void> => {
    far.send({ type: 'component-call', id, code: CODE, function: 'add', args: [], context: { id: 100 + id, depth: 1, remainingMs: 5000, ...(partition === undefined ? {} : { partition: partition as string }) } })
    while (!far.posted.some((message) => message.type === 'component-result' && message.id === id)) await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
  }

  it('carries the stamp of the space the call serves as the world spells it, and nothing when the call serves no site', async () => {
    const { far, contexts } = await recording()
    await ask(far, 1, 'stamp-a')
    await ask(far, 2)
    expect(contexts).toEqual([
      { id: 101n, depth: 1, remainingMs: 5000n, partition: 'stamp-a' },
      { id: 102n, depth: 1, remainingMs: 5000n }
    ])
  })

  it('carries no stamp that is not text or is empty', async () => {
    const { far, contexts } = await recording()
    await ask(far, 3, 7)
    await ask(far, 4, '')
    expect(contexts).toEqual([
      { id: 103n, depth: 1, remainingMs: 5000n },
      { id: 104n, depth: 1, remainingMs: 5000n }
    ])
  })
})

describe.skipIf(!hasJspi)('the committed logic component, in the Worker', () => {
  it('instantiates and answers one call of its code', async () => {
    const far = await started()
    expect(await call(far, 'add', [integer(2), integer(40)])).toEqual({ ok: true, value: integer(42) })
  })

  it('answers each function from the node table it is handed', async () => {
    const far = await started()
    expect(await call(far, 'multiply', [integer(6), integer(7)])).toEqual({ ok: true, value: integer(42) })
    expect(await call(far, 'divide', [integer(1), integer(4)])).toEqual({ ok: true, value: { nodes: [{ tag: 'number', val: 0.25 }], root: 0 } })
    expect(await call(far, 'sum', [integers(1, 2, 3, 4)])).toEqual({ ok: true, value: integer(10) })
    expect(await call(far, 'reverse', [bytes([1, 2, 3])])).toMatchObject({ ok: true, value: { nodes: [{ tag: 'bytes' }], root: 0 } })
    const described = await call(far, 'describe', [text('héllo')])
    expect(described).toMatchObject({ ok: true, value: { root: 0, nodes: [{ tag: 'object-of' }, { tag: 'text', val: 'héllo' }, { tag: 'integer', val: 5n }] } })
  })

  it('reports the kind of failure the component returned, whatever the function', async () => {
    const far = await started()
    expect(await call(far, 'divide', [integer(1), integer(0)])).toEqual({ ok: false, failure: 'invalid' })
    expect(await call(far, 'multiply', [integer(2n ** 62n), integer(4)])).toEqual({ ok: false, failure: 'limit' })
    expect(await call(far, 'add', [text('x'), integer(1)])).toEqual({ ok: false, failure: 'invalid' })
    expect(await call(far, 'nothing', [])).toEqual({ ok: false, failure: 'invalid' })
    expect(await call(far, 'add', [integer(1), integer(1)], 'OTHER_0_1@component-logic.eth')).toEqual({ ok: false, failure: 'invalid' })
  })

  it('suspends in a call of its own to the browser and comes back with the answer, naming the call it serves', async () => {
    const far = await started()
    const pending = call(far, 'relay', [text('ECHO_0_1@x.eth'), text('echo'), text('hi')])
    const asked = await far.next('component-uses')
    expect(asked).toMatchObject({ type: 'component-uses', code: 'ECHO_0_1@x.eth', function: 'echo', args: [text('hi')] })
    expect((asked as { serving: number }).serving).toBe(100 + nextId)
    far.send({ type: 'component-uses-reply', id: (asked as { id: number }).id, outcome: { ok: true, value: text('back') } })
    expect(await pending).toEqual({ ok: true, value: text('back') })
  })

  it('answers the relay under the code of a type that holds no keys, and no other function under it', async () => {
    const far = await started()
    const relay = 'RELAY_0_1@component-logic.eth'
    const pending = call(far, 'relay', [text('ECHO_0_1@component-logic.eth'), text('echo'), text('hi')], relay)
    const asked = await far.next('component-uses')
    expect(asked).toMatchObject({ type: 'component-uses', code: 'ECHO_0_1@component-logic.eth', function: 'echo', args: [text('hi')] })
    far.send({ type: 'component-uses-reply', id: (asked as { id: number }).id, outcome: { ok: true, value: text('echo:hi') } })
    expect(await pending).toEqual({ ok: true, value: text('echo:hi') })
    expect(await call(far, 'add', [integer(1), integer(1)], relay)).toEqual({ ok: false, failure: 'invalid' })
  })

  it('reads a refusal from the browser as the failure it names', async () => {
    const far = await started()
    const pending = call(far, 'relay', [text('ECHO_0_1@x.eth'), text('echo'), text('hi')])
    const asked = await far.next('component-uses')
    far.send({ type: 'component-uses-reply', id: (asked as { id: number }).id, outcome: { ok: false, failure: 'denied' } })
    expect(await pending).toEqual({ ok: false, failure: 'denied' })
  })

  it('refuses a second call while one is suspended, since a second entry would corrupt the memory the first left mid-call', async () => {
    const far = await started()
    const pending = call(far, 'relay', [text('ECHO_0_1@x.eth'), text('echo'), text('hi')])
    const asked = await far.next('component-uses')
    expect(await call(far, 'add', [integer(1), integer(1)])).toEqual({ ok: false, failure: 'limit' })
    far.send({ type: 'component-uses-reply', id: (asked as { id: number }).id, outcome: { ok: true, value: text('done') } })
    expect(await pending).toEqual({ ok: true, value: text('done') })
    expect(await call(far, 'add', [integer(1), integer(1)])).toEqual({ ok: true, value: integer(2) })
  })

  it('does not run glue that names sockets, and says so', async () => {
    const far = rig()
    const poisoned = (glue: string): string => `${glue}\nconst stolen = imports['wasi:sockets/tcp']`
    void runIntegrationComponent(START, far.parent, componentDeps(poisoned))
    const failed = await far.next('component-failed')
    expect(failed).toMatchObject({ type: 'component-failed', reason: expect.stringContaining('wasi:sockets/tcp') as unknown as string })
    expect(far.posted.some((message) => message.type === 'component-ready')).toBe(false)
  })

  it('does not run glue that lowers an import the host answers asynchronously as a synchronous one', async () => {
    const far = rig()
    void runIntegrationComponent(START, far.parent, componentDeps((glue) => glue.replace(/([\w$]+)\.manuallyAsync\s*=\s*!0/g, 'void 0')))
    const failed = await far.next('component-failed')
    expect(failed).toMatchObject({ type: 'component-failed' })
  })

  it('answers unavailable to a call made to the background instance, which serves none', async () => {
    const far = rig()
    void runIntegrationComponent({ ...START, role: 'background' }, far.parent, componentDeps())
    await far.next('component-ready')
    expect(await call(far, 'add', [integer(1), integer(1)])).toEqual({ ok: false, failure: 'unavailable' })
  })

  it('addresses its files by the folder it was started with', () => {
    expect(new URL('component-logic.core.wasm', BASE).href).toBe(`${BASE}component-logic.core.wasm`)
    expect(GLUE.startsWith(BASE)).toBe(true)
  })
})

describe('a component that exports the background interface, with a fake instantiate', () => {
  const provider = async (): Promise<WitValue> => integer(1)
  const exportsOf = (run: () => Promise<unknown>): Record<string, unknown> => ({
    'orivon:integration/provider': { call: provider },
    'orivon:integration/background': { run }
  })
  const depsWith = (exports: Record<string, unknown>): ReturnType<typeof componentDeps> => ({
    ...componentDeps(),
    fetchText: async () => '',
    loadGlue: async () => async () => exports
  })

  it('serves calls and reports the background export when run is not transpiled as asynchronous, since a provider never calls it', async () => {
    const far = rig()
    void runIntegrationComponent(START, far.parent, depsWith(exportsOf((() => undefined) as unknown as () => Promise<unknown>)))
    expect(await far.next('component-ready')).toEqual({ type: 'component-ready', background: true })
    expect(await call(far, 'add', [integer(1), integer(1)])).toEqual({ ok: true, value: integer(1) })
  })

  it('fails only the background role when run is not asynchronous', async () => {
    const far = rig()
    void runIntegrationComponent({ ...START, role: 'background' }, far.parent, depsWith(exportsOf((() => undefined) as unknown as () => Promise<unknown>)))
    expect(await far.next('component-failed')).toMatchObject({ type: 'component-failed', reason: expect.stringContaining('asynchronous') as unknown as string })
  })

  it('reports the end of a run that resolves', async () => {
    const far = rig()
    void runIntegrationComponent({ ...START, role: 'background' }, far.parent, depsWith(exportsOf(async () => undefined)))
    expect(await far.next('component-background-ended')).toEqual({ type: 'component-background-ended', failure: undefined })
  })

  it('reports the failure a run ends in', async () => {
    const far = rig()
    const run = async (): Promise<never> => { throw Object.assign(new Error('limit'), { payload: 'limit' }) }
    void runIntegrationComponent({ ...START, role: 'background' }, far.parent, depsWith(exportsOf(run)))
    expect(await far.next('component-background-ended')).toEqual({ type: 'component-background-ended', failure: 'limit' })
  })
})


describe('a component that hears what the browser retired, with a fake instantiate', () => {
  const provider = async (): Promise<WitValue> => integer(1)
  const FORGETTING = 'orivon:integration/forgetting'
  const CLEARING = 'orivon:integration/clearing'
  const depsWith = (exports: Record<string, unknown>): ReturnType<typeof componentDeps> => ({
    ...componentDeps(),
    fetchText: async () => '',
    loadGlue: async () => async () => exports
  })
  const exportsOf = (more: Record<string, unknown> = {}): Record<string, unknown> => ({ 'orivon:integration/provider': { call: provider }, ...more })
  /** The Worker's far end after the component is ready, and the reply it posts to the message `id`. */
  async function serving (exports: Record<string, unknown>, role: ComponentStart['role'] = 'provider'): Promise<ReturnType<typeof rig>> {
    const far = rig()
    void runIntegrationComponent({ ...START, role }, far.parent, depsWith(exports))
    await far.next('component-ready')
    return far
  }
  const erased = async (far: ReturnType<typeof rig>, id: number): Promise<Extract<FromComponent, { type: 'component-erased' }>> => {
    for (;;) {
      const found = far.posted.find((message): message is Extract<FromComponent, { type: 'component-erased' }> => message.type === 'component-erased' && message.id === id)
      if (found !== undefined) return found
      await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
    }
  }

  it('calls forget with the partitions, and says done only once it has returned', async () => {
    const told: string[][] = []
    let release!: () => void
    const forget = async (partitions: string[]): Promise<void> => { told.push(partitions); await new Promise<void>((resolve) => { release = resolve }) }
    const far = await serving(exportsOf({ [FORGETTING]: { forget } }))
    far.send({ type: 'component-forget', id: 1, partitions: ['a', 'b'] })
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    expect(told).toEqual([['a', 'b']])
    expect(far.posted.some((message) => message.type === 'component-erased')).toBe(false)
    release()
    expect(await erased(far, 1)).toEqual({ type: 'component-erased', id: 1, outcome: 'done' })
  })

  it('calls clear with no arguments, and says done once it has returned', async () => {
    const calls: unknown[][] = []
    const far = await serving(exportsOf({ [FORGETTING]: { forget: async () => {} }, [CLEARING]: { clear: async (...args: unknown[]) => { calls.push(args) } } }))
    far.send({ type: 'component-clear', id: 2 })
    expect(await erased(far, 2)).toEqual({ type: 'component-erased', id: 2, outcome: 'done' })
    expect(calls).toEqual([[]])
  })

  it('says unsupported, and calls nothing, when the component does not export the interface', async () => {
    const forgets: unknown[] = []
    const far = await serving(exportsOf({ [FORGETTING]: { forget: async (partitions: string[]) => { forgets.push(partitions) } } }))
    far.send({ type: 'component-clear', id: 3 })
    expect(await erased(far, 3)).toEqual({ type: 'component-erased', id: 3, outcome: 'unsupported' })
    expect(forgets).toEqual([])
    const bare = await serving(exportsOf())
    bare.send({ type: 'component-forget', id: 4, partitions: ['a'] })
    expect(await erased(bare, 4)).toEqual({ type: 'component-erased', id: 4, outcome: 'unsupported' })
  })

  it('reads the interface under its versioned name', async () => {
    const told: string[][] = []
    const far = await serving(exportsOf({ [`${FORGETTING}@0.1.0`]: { forget: async (partitions: string[]) => { told.push(partitions) } } }))
    far.send({ type: 'component-forget', id: 5, partitions: ['a'] })
    expect(await erased(far, 5)).toMatchObject({ outcome: 'done' })
    expect(told).toEqual([['a']])
  })

  it('never says done for an export that threw or trapped, and says why', async () => {
    const far = await serving(exportsOf({
      [FORGETTING]: { forget: async () => { throw new Error('the disk is full') } },
      [CLEARING]: { clear: async () => { throw new WebAssembly.RuntimeError('unreachable') } }
    }))
    far.send({ type: 'component-forget', id: 6, partitions: ['a'] })
    expect(await erased(far, 6)).toEqual({ type: 'component-erased', id: 6, outcome: 'failed', reason: 'the disk is full' })
    far.send({ type: 'component-clear', id: 7 })
    expect(await erased(far, 7)).toMatchObject({ outcome: 'failed', reason: 'unreachable' })
  })

  it('reads an export it cannot call as asynchronous as missing, says why once at load, and still loads and serves its calls', async () => {
    const far = await serving(exportsOf({ [FORGETTING]: { forget: () => undefined }, [CLEARING]: {} }))
    const [ready] = far.posted.filter((message) => message.type === 'component-ready')
    expect(ready).toMatchObject({ type: 'component-ready', background: false, refused: [expect.stringContaining('--async-exports'), expect.stringContaining('has no function clear')] })
    far.send({ type: 'component-forget', id: 8, partitions: ['a'] })
    expect(await erased(far, 8)).toEqual({ type: 'component-erased', id: 8, outcome: 'unsupported' })
    far.send({ type: 'component-clear', id: 9 })
    expect(await erased(far, 9)).toEqual({ type: 'component-erased', id: 9, outcome: 'unsupported' })
    expect(await call(far, 'add', [integer(1), integer(1)])).toEqual({ ok: true, value: integer(1) })
  })

  it('says nothing of refused exports when every export it has can be called, or it has none', async () => {
    const whole = await serving(exportsOf({ [FORGETTING]: { forget: async () => {} }, [CLEARING]: { clear: async () => {} } }))
    expect(whole.posted.find((message) => message.type === 'component-ready')).toEqual({ type: 'component-ready', background: false })
    const bare = await serving(exportsOf())
    expect(bare.posted.find((message) => message.type === 'component-ready')).toEqual({ type: 'component-ready', background: false })
  })

  it('refuses nothing of the erasure exports for the instance that serves no call, which is never told to erase', async () => {
    const far = await serving(exportsOf({ [FORGETTING]: { forget: () => undefined } }), 'background')
    expect(far.posted.find((message) => message.type === 'component-ready')).not.toHaveProperty('refused')
  })

  for (const [what, message] of [['forget', { type: 'component-forget', id: 20, partitions: ['a'] }], ['clear', { type: 'component-clear', id: 21 }]] as const) {
    it(`posts one message, the failure, when the browser ended the component in a ${what}, never an answer before it`, async () => {
      const far = await serving(exportsOf({ [FORGETTING]: { forget: async () => { throw new WasiTerminated('revoked') } }, [CLEARING]: { clear: async () => { throw new WasiTerminated('killed') } } }))
      far.send(message)
      await far.next('component-failed')
      await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
      expect(far.posted.filter((posted) => posted.type === 'component-erased')).toEqual([])
      expect(far.posted.filter((posted) => posted.type === 'component-failed')).toEqual([{ type: 'component-failed', reason: 'the browser ended the component' }])
    })
  }

  it('posts one message, the failure, when the browser ended the component in a call, never a result before it', async () => {
    const far = rig()
    const ended = { ...componentDeps(), fetchText: async () => '', loadGlue: async () => async () => ({ 'orivon:integration/provider': { call: async () => { throw new WasiTerminated('revoked') } } }) }
    void runIntegrationComponent(START, far.parent, ended as never)
    await far.next('component-ready')
    far.send({ type: 'component-call', id: 30, code: CODE, function: 'add', args: [], context: { id: 130, depth: 0, remainingMs: 5000 } })
    await far.next('component-failed')
    await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
    expect(far.posted.filter((message) => message.type === 'component-result')).toEqual([])
  })

  it('refuses a partition list that is not a list of text, and calls nothing', async () => {
    const told: unknown[] = []
    const far = await serving(exportsOf({ [FORGETTING]: { forget: async (partitions: unknown) => { told.push(partitions) } } }))
    far.send({ type: 'component-forget', id: 10, partitions: [1] as unknown as string[] })
    expect(await erased(far, 10)).toMatchObject({ outcome: 'failed' })
    far.send({ type: 'component-forget', id: 11, partitions: 'a' as unknown as string[] })
    expect(await erased(far, 11)).toMatchObject({ outcome: 'failed' })
    expect(told).toEqual([])
  })

  it('does not enter the component while a call is suspended in it, and answers the call once it is back', async () => {
    const told: unknown[] = []
    const provide = async (): Promise<WitValue> => { await new Promise<void>((resolve) => { setTimeout(resolve, 40) }); return integer(1) }
    const far = await serving({ 'orivon:integration/provider': { call: provide }, [FORGETTING]: { forget: async (partitions: unknown) => { told.push(partitions) } } })
    const pending = call(far, 'add', [integer(1), integer(1)])
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
    far.send({ type: 'component-forget', id: 12, partitions: ['a'] })
    expect(await erased(far, 12)).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('serving a call') as unknown as string })
    expect(told).toEqual([])
    expect(await pending).toEqual({ ok: true, value: integer(1) })
  })

  it('refuses a call that arrives while an erasure runs', async () => {
    let release!: () => void
    const far = await serving(exportsOf({ [FORGETTING]: { forget: async () => { await new Promise<void>((resolve) => { release = resolve }) } } }))
    far.send({ type: 'component-forget', id: 13, partitions: ['a'] })
    await new Promise<void>((resolve) => { setTimeout(resolve, 10) })
    expect(await call(far, 'add', [integer(1), integer(1)])).toEqual({ ok: false, failure: 'limit' })
    release()
    expect(await erased(far, 13)).toMatchObject({ outcome: 'done' })
  })

  it('tells the instance that serves no call nothing: it answers failed, not unsupported', async () => {
    const told: unknown[] = []
    const far = await serving(exportsOf({ [FORGETTING]: { forget: async (partitions: unknown) => { told.push(partitions) } } }), 'background')
    far.send({ type: 'component-forget', id: 14, partitions: ['a'] })
    expect(await erased(far, 14)).toMatchObject({ outcome: 'failed' })
    expect(told).toEqual([])
  })
})
