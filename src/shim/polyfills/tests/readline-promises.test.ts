// `readline/promises`: every scenario runs on Node 24.11.1's own `node:readline/promises` and on the page's, each over its own
// streams, and the two transcripts (what was written, what a step returned, resolved, rejected or threw, whole errors
// included) must be equal. The callback interface the promise one extends is held to Node in readline-interface.test.ts.

import { PassThrough, Readable, Writable } from 'node:stream'
import nodeReadline from 'node:readline'
import nodePromises from 'node:readline/promises'
import { describe, expect, it } from 'vitest'
import shimReadline from '../readline.js'
import shimPromises from '../readline-promises.js'
import { attempt, seen } from './events-support.js'
import { settle, withTerm } from './readline-support.js'

type Promises = typeof nodePromises

const implementations: ReadonlyArray<readonly [string, Promises, typeof nodeReadline]> = [
  ['node', nodePromises, nodeReadline],
  ['shim', shimPromises as unknown as Promises, shimReadline as unknown as typeof nodeReadline]
]

/** Runs `scenario` on both and requires equal transcripts; returns Node's so a caller can also say what it holds. */
async function same (scenario: (impl: Promises, readline: typeof nodeReadline, log: (...entry: unknown[]) => void) => Promise<void> | void, term: string | undefined = 'xterm'): Promise<unknown[]> {
  const transcripts: Record<string, unknown[]> = {}
  for (const [name, impl, readline] of implementations) {
    const log: unknown[] = []
    await withTerm(term, async () => {
      await scenario(impl, readline, (...entry) => log.push(entry))
      await settle()
    })
    transcripts[name] = log
  }
  expect(transcripts.shim).toEqual(transcripts.node)
  return transcripts.node as unknown[]
}

/** A Writable that records each write, in the order made, and calls back. */
function recorder (log: (...entry: unknown[]) => void, label = 'out', options: { calls?: boolean } = {}): Writable {
  return new Writable({
    write (chunk, _encoding, done) {
      log(label, String(chunk))
      if (options.calls !== false) done()
    }
  })
}

/** What a promise did by the time every callback already queued has run. */
async function fate (promise: Promise<unknown>): Promise<unknown> {
  let result: unknown = ['pending']
  promise.then((value) => { result = ['resolved', value] }, (error: unknown) => { result = ['rejected', seen(error)] })
  await settle(20)
  return result
}

describe('the module', () => {
  it('has the members and shapes Node gives', () => {
    const shapes = implementations.map(([, impl]) => ({
      keys: Object.keys(impl),
      readline: Object.getOwnPropertyNames(impl.Readline.prototype),
      names: [impl.Interface.name, impl.Readline.name, impl.createInterface.name],
      lengths: [impl.Interface.length, impl.Readline.length, impl.createInterface.length, impl.Interface.prototype.question.length],
      interfaceMembers: Object.getOwnPropertyNames(impl.Interface.prototype),
      types: [typeof impl.Interface, typeof impl.Readline, typeof impl.createInterface],
      readlineIsClass: /^class\b/.test(Function.prototype.toString.call(impl.Readline)),
      interfaceIsClass: /^class\b/.test(Function.prototype.toString.call(impl.Interface))
    }))
    expect(shapes[1]).toEqual(shapes[0])
    expect(shapes[0]?.keys).toEqual(['Interface', 'Readline', 'createInterface'])
    expect(shapes[0]?.interfaceMembers).toEqual(['constructor', 'question'])
  })

  it('is what readline.promises holds, as an own, enumerable property that can be written', () => {
    const readings = implementations.map(([, impl, readline]) => {
      const descriptor = Object.getOwnPropertyDescriptor(readline, 'promises')
      return {
        same: readline.promises === impl,
        enumerable: descriptor?.enumerable,
        configurable: descriptor?.configurable,
        listed: Object.keys(readline).includes('promises'),
        own: Object.hasOwn(readline, 'promises')
      }
    })
    expect(readings[1]).toEqual(readings[0])
    expect(readings[0]?.same).toBe(true)
  })

  it('makes an interface that is not an instance of readline.Interface and extends the callback interface', () => {
    const readings = implementations.map(([, impl, readline]) => {
      const input = new PassThrough()
      const rl = impl.createInterface({ input, output: new PassThrough() })
      const reading = {
        ofPromises: rl instanceof impl.Interface,
        ofCallbacks: rl instanceof readline.Interface,
        extendsCallbacks: Object.getPrototypeOf(impl.Interface) === readline.Interface,
        name: rl.constructor.name,
        prototypeMembers: Object.getOwnPropertyNames(Object.getPrototypeOf(rl) as object)
      }
      rl.close()
      return reading
    })
    expect(readings[1]).toEqual(readings[0])
    expect(readings[0]?.ofPromises).toBe(true)
  })
})

describe('createInterface', () => {
  it('takes the options object and the four positional arguments, and gives the interface its question', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const input = new PassThrough()
      const options = impl.createInterface({ input, output: recorder(log), terminal: false, prompt: '> ' })
      const positional = impl.createInterface(new PassThrough(), recorder(log, 'positional'), undefined, false)
      log('shapes', options instanceof impl.Interface, positional instanceof impl.Interface, typeof options.question, options.getPrompt())
      const first = options.question('name? ')
      input.write('ada\n')
      log('answer', await first)
      options.close()
      positional.close()
    })
    expect(transcript).toContainEqual(['answer', 'ada'])
  })

  it.each([
    ['no argument', undefined],
    ['an empty object', {}],
    ['a number', 5],
    ['an input with no on', { input: {} }],
    ['a bad completer', { input: new PassThrough(), completer: 'x' }],
    ['a bad tabSize', { input: new PassThrough(), tabSize: 0 }],
    ['a bad signal', { input: new PassThrough(), signal: 5 }]
  ])('answers %s as Node does', (_name, argument) => {
    const results = implementations.map(([, impl]) => {
      const options = typeof argument === 'object' && argument !== null && 'input' in argument ? { ...argument, input: new PassThrough() } : argument
      return attempt(() => { const rl = impl.createInterface(options as never); rl.close(); return 'made' })
    })
    expect(results[1]).toEqual(results[0])
  })
})

describe('question', () => {
  it('writes the query and resolves with the line that answers it, one question at a time, on a plain stream', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const input = new PassThrough()
      const rl = impl.createInterface({ input, output: recorder(log), terminal: false })
      rl.on('line', (line) => log('line', line))
      const first = rl.question('first? ')
      input.write('one\ntwo\n')
      log('first', await first)
      await settle()
      const second = rl.question('second? ')
      input.write('three\n')
      log('second', await second)
      rl.close()
    })
    expect(transcript).toContainEqual(['first', 'one'])
    expect(transcript).toContainEqual(['second', 'three'])
  })

  it('answers the options argument as Node does: none, an empty object, null, a signal that is undefined, null, or a bad type', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      for (const options of [undefined, {}, null, { signal: undefined }, { signal: null }, { signal: 5 }, { signal: 'x' }, { signal: {} }, { signal: { aborted: false } }, { signal: false }, { signal: 0 }]) {
        const input = new PassThrough()
        const rl = impl.createInterface({ input, output: recorder(log), terminal: false })
        const asked = rl.question('q? ', options as never)
        input.write('a\n')
        log('options', options === undefined ? 'undefined' : JSON.stringify(options), await fate(asked))
        rl.close()
      }
    })
    expect(transcript.length).toBeGreaterThan(10)
  })

  it('rejects with an AbortError whose cause is the signal\'s reason, and takes the question back, when the signal fires', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const input = new PassThrough()
      const rl = impl.createInterface({ input, output: recorder(log), terminal: false })
      rl.on('line', (line) => log('line', line))
      const controller = new AbortController()
      const asked = rl.question('q? ', { signal: controller.signal })
      controller.abort(new Error('stop'))
      const result = (await fate(asked)) as [string, { name: string, code: string, message: string, cause: unknown }]
      log('aborted', result[0], result[1].name, result[1].code, result[1].message, result[1].cause)
      // The question is gone: a line now is an ordinary line, and a fresh question can be asked.
      input.write('after\n')
      await settle()
      const next = rl.question('again? ')
      input.write('next\n')
      log('next', await next)
      rl.close()
    })
    expect(transcript).toContainEqual(['aborted', 'rejected', 'AbortError', 'ABORT_ERR', 'The operation was aborted', ['error', 'Error', 'stop']])
    expect(transcript).toContainEqual(['line', 'after'])
  })

  it('rejects with the whole error Node builds, for an abort with the default reason', async () => {
    await same(async (impl, _readline, log) => {
      const rl = impl.createInterface({ input: new PassThrough(), output: recorder(log), terminal: false })
      const controller = new AbortController()
      const asked = rl.question('q? ', { signal: controller.signal })
      controller.abort()
      const result = (await fate(asked)) as [string, { name: string, code: string, message: string, cause: unknown }]
      log('whole', result[0], result[1].name, result[1].code, result[1].message, (result[1].cause as { name?: string }).name)
      rl.close()
    })
  })

  it('rejects at once, writing no query, for a signal already aborted', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const rl = impl.createInterface({ input: new PassThrough(), output: recorder(log), terminal: false })
      for (const reason of [undefined, 'why', new Error('boom'), 0]) {
        const signal = reason === undefined ? AbortSignal.abort() : AbortSignal.abort(reason)
        const result = (await fate(rl.question('q? ', { signal }))) as [string, { name: string, code: string, cause: unknown }]
        log('pre', result[0], result[1].name, result[1].code, result[1].cause instanceof Error ? result[1].cause.name : result[1].cause)
      }
      rl.close()
    })
    expect(transcript.filter((entry) => (entry as unknown[])[0] === 'out')).toEqual([])
  })

  it('forgets the listener on the signal once the question is answered', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const input = new PassThrough()
      const rl = impl.createInterface({ input, output: recorder(log), terminal: false })
      const controller = new AbortController()
      const asked = rl.question('q? ', { signal: controller.signal })
      input.write('answered\n')
      log('answer', await asked)
      controller.abort()
      await settle()
      input.write('plain\n')
      rl.on('line', (line) => log('line', line))
      await settle()
      rl.close()
    })
    expect(transcript).toContainEqual(['answer', 'answered'])
  })

  it('rejects with ERR_USE_AFTER_CLOSE for a question on a closed interface, as Node does', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const rl = impl.createInterface({ input: new PassThrough(), output: recorder(log), terminal: false })
      rl.close()
      log('closed', await fate(rl.question('q? ')))
      log('closed with signal', await fate(rl.question('q? ', { signal: new AbortController().signal })))
    })
    expect(JSON.stringify(transcript)).toContain('ERR_USE_AFTER_CLOSE')
  })

  it('asks a second question while the first waits as Node does, and answers only what Node answers', async () => {
    await same(async (impl, _readline, log) => {
      const input = new PassThrough()
      const rl = impl.createInterface({ input, output: recorder(log), terminal: false })
      rl.on('line', (line) => log('line', line))
      const first = rl.question('first? ')
      const second = rl.question('second? ')
      input.write('a\nb\n')
      log('first', await fate(first))
      log('second', await fate(second))
      rl.close()
      log('after close', await fate(second))
    })
  })

  it('rejects a question that is waiting when the input ends or the interface closes, as Node does', async () => {
    await same(async (impl, _readline, log) => {
      const input = new PassThrough()
      const rl = impl.createInterface({ input, output: recorder(log), terminal: false })
      rl.on('close', () => log('close'))
      const asked = rl.question('q? ')
      input.end()
      log('ended', await fate(asked))
      const second = impl.createInterface({ input: new PassThrough(), output: recorder(log, 'second'), terminal: false })
      const waiting = second.question('q? ')
      second.close()
      log('closed', await fate(waiting))
    })
  })

  it('rejects with an AbortError on Ctrl+C in a terminal, and answers with the typed line otherwise', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const input = Object.assign(new PassThrough(), { setRawMode () { return input }, isRaw: false })
      const output = Object.assign(recorder(log, 'tty'), { columns: 80, isTTY: true })
      const rl = impl.createInterface({ input, output, terminal: true })
      rl.on('SIGINT', () => log('SIGINT'))
      rl.on('close', () => log('close'))
      const typed = rl.question('typed? ')
      input.write('ab\r')
      log('typed', await fate(typed))
      const cancelled = rl.question('cancelled? ')
      input.write('\u0003')
      log('cancelled', await fate(cancelled))
      rl.close()
    })
    expect(JSON.stringify(transcript)).toContain('ab')
  })

  it('answers with the line a terminal edited, with the prompt it wrote', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const input = Object.assign(new PassThrough(), { setRawMode () { return input }, isRaw: false })
      const output = Object.assign(recorder(log, 'tty'), { columns: 40, isTTY: true })
      const rl = impl.createInterface({ input, output, terminal: true, prompt: '$ ' })
      const asked = rl.question('edit? ')
      input.write('abc')
      await settle()
      for (const keys of ['\u001b[D', '\u001b[D', 'x', '\r']) {
        input.write(keys)
        await settle()
      }
      log('edited', await fate(asked))
      rl.close()
    })
    expect(JSON.stringify(transcript)).toContain('axbc')
  })
})

describe('Readline', () => {
  const streams: ReadonlyArray<readonly [string, (log: (...entry: unknown[]) => void) => unknown]> = [
    ['a Writable', (log) => recorder(log)],
    ['a PassThrough', () => new PassThrough()],
    ['an ended Writable', (log) => { const stream = recorder(log); stream.end(); return stream }],
    ['a destroyed Writable', (log) => { const stream = recorder(log); stream.destroy(); return stream }],
    ['a Readable', () => new Readable({ read () { /* nothing */ } })],
    ['an object with write and on, and no writable', () => ({ write () { return true }, on () { /* none */ } })],
    ['an object with writable true, write and on', () => ({ writable: true, write () { return true }, on () { /* none */ } })],
    ['an object with writable false, write and on', () => ({ writable: false, write () { return true }, on () { /* none */ } })],
    ['an object with write alone', () => ({ writable: true, write () { return true } })],
    ['an empty object', () => ({})],
    ['null', () => null],
    ['undefined', () => undefined],
    ['a number', () => 5],
    ['a string', () => 'stream']
  ]

  it.each(streams)('answers %s as the stream of a new Readline as Node does', (_name, make) => {
    const results = implementations.map(([, impl]) => attempt(() => { const readline = new impl.Readline(make(() => undefined) as never); return readline instanceof impl.Readline }))
    expect(results[1]).toEqual(results[0])
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty object', {}],
    ['autoCommit true', { autoCommit: true }],
    ['autoCommit false', { autoCommit: false }],
    ['autoCommit null', { autoCommit: null }],
    ['autoCommit undefined', { autoCommit: undefined }],
    ['autoCommit 1', { autoCommit: 1 }],
    ['autoCommit a string', { autoCommit: 'x' }],
    ['autoCommit an object', { autoCommit: {} }],
    ['a number', 5],
    ['a string', 'x']
  ])('answers the options %s as Node does', (_name, options) => {
    const results = implementations.map(([, impl]) => attempt(() => { new impl.Readline(new PassThrough(), options as never); return 'made' }))
    expect(results[1]).toEqual(results[0])
  })

  it('keeps what it is told until commit, writes it as one chunk, and starts again', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const readline = new impl.Readline(recorder(log))
      log('chain', readline.cursorTo(3) === readline, readline.clearLine(0) === readline, readline.moveCursor(1, 2) === readline, readline.clearScreenDown() === readline)
      log('before', 'nothing written yet')
      await settle()
      log('commit', await readline.commit())
      log('second commit', await readline.commit())
      readline.cursorTo(0, 0)
      log('commit', await readline.commit())
    })
    expect(transcript).toContainEqual(['out', '\u001b[4G\u001b[2K\u001b[1C\u001b[2B\u001b[0J'])
  })

  it('drops what is pending on rollback, and rollback and commit are chainable and repeatable', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const readline = new impl.Readline(recorder(log))
      readline.cursorTo(1, 2).clearLine(-1).clearLine(1)
      log('rollback', readline.rollback() === readline)
      await readline.commit()
      readline.moveCursor(-3, -4).cursorTo(9)
      readline.rollback().rollback()
      readline.clearScreenDown()
      await readline.commit()
      log('rollback with nothing pending', readline.rollback() === readline)
    })
    expect(transcript).toContainEqual(['out', ''])
    expect(transcript).toContainEqual(['out', '\u001b[0J'])
  })

  it('writes every direction and position it is given, as Node writes it', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const readline = new impl.Readline(recorder(log))
      for (const x of [0, 1, 79, 1000, -1, -100]) readline.cursorTo(x)
      for (const [x, y] of [[0, 0], [5, 7], [-1, -1], [1, 0], [0, 1]] as const) readline.cursorTo(x, y)
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 3], [-2, -3], [-2, 3], [2, -3]] as const) readline.moveCursor(dx, dy)
      for (const dir of [-1, 0, 1] as const) readline.clearLine(dir)
      readline.clearScreenDown()
      await readline.commit()
    })
    expect(transcript.length).toBe(1)
  })

  it('writes at once, a tick later and in order, with autoCommit', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const readline = new impl.Readline(recorder(log), { autoCommit: true })
      readline.clearScreenDown().cursorTo(2).moveCursor(1, 1).clearLine(1).cursorTo(1, 1)
      log('synchronously', 'nothing yet')
      await new Promise<void>((resolve) => process.nextTick(resolve))
      log('next tick', 'queued')
      await settle()
      log('commit', await readline.commit())
      readline.rollback()
      readline.cursorTo(4)
      readline.rollback()
      await settle()
    })
    expect(transcript.filter((entry) => (entry as unknown[])[0] === 'out').length).toBeGreaterThanOrEqual(5)
  })

  it('answers each of the three argument checks as Node does, for every value', () => {
    const values: unknown[] = [0, 1, -1, 1.5, NaN, Infinity, -Infinity, 2 ** 53, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, '1', '', null, undefined, {}, [], true, 1n, Symbol('s'), () => 1]
    for (const method of ['cursorTo', 'moveCursor', 'clearLine'] as const) {
      for (const first of values) {
        for (const second of values) {
          const results = implementations.map(([, impl]) => {
            const readline = new impl.Readline(new PassThrough())
            return attempt(() => (readline[method] as (...args: unknown[]) => unknown)(first, second) === readline)
          })
          expect(results[1], `${method}(${String(first)}, ${String(second)})`).toEqual(results[0])
        }
      }
    }
  })

  it('answers clearLine with the one argument, and cursorTo with a missing y, as Node does', () => {
    const results = implementations.map(([, impl]) => {
      const readline = new impl.Readline(new PassThrough())
      return [
        attempt(() => (readline.clearLine as () => unknown)()),
        attempt(() => (readline.cursorTo as () => unknown)()),
        attempt(() => (readline.moveCursor as () => unknown)()),
        attempt(() => (readline.moveCursor as (dx: number) => unknown)(0)),
        attempt(() => (readline.moveCursor as (dx: number) => unknown)(2)),
        attempt(() => readline.clearScreenDown())
      ].map((reading) => (reading as { threw?: unknown }).threw ?? 'ok')
    })
    expect(results[1]).toEqual(results[0])
  })

  it('answers the write of a commit that the stream never calls back, and one whose stream throws, as Node does', async () => {
    await same(async (impl, _readline, log) => {
      const silent = new impl.Readline(recorder(log, 'silent', { calls: false }))
      silent.cursorTo(1)
      log('silent', await fate(silent.commit()))
      const throwing = new impl.Readline(Object.assign(recorder(log), { write () { throw new Error('refused') } }))
      throwing.cursorTo(1)
      log('throwing', await fate(throwing.commit()))
    })
  })

  it('keeps the writes of two Readline on one stream apart', async () => {
    const transcript = await same(async (impl, _readline, log) => {
      const stream = recorder(log)
      const first = new impl.Readline(stream)
      const second = new impl.Readline(stream)
      first.cursorTo(1)
      second.cursorTo(2)
      await second.commit()
      await first.commit()
    })
    expect(transcript).toEqual([['out', '\u001b[3G'], ['out', '\u001b[2G']])
  })

  it('keeps its stream and pending list out of reach, as Node does', () => {
    const results = implementations.map(([, impl]) => {
      const readline = new impl.Readline(new PassThrough())
      readline.cursorTo(1)
      return {
        own: Object.getOwnPropertyNames(readline),
        symbols: Object.getOwnPropertySymbols(readline).length,
        json: JSON.stringify(readline),
        keys: Object.keys(readline),
        called: attempt(() => (impl.Readline as unknown as (stream: unknown) => unknown)(new PassThrough()))
      }
    })
    expect(results[1]).toEqual(results[0])
  })
})
