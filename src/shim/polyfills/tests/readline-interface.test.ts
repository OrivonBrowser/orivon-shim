// `readline.Interface` over streams that are not a terminal, and the shape of the constructor: every scenario runs on
// Node 24.11.1's own `readline` and on the page's, and the two transcripts (what the interface wrote, what it emitted,
// what a step threw) must be equal. The terminal's editing is in readline-terminal.test.ts.

import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import nodeReadline from 'node:readline'
import shimReadline from '../readline.js'
import { Interface as ShimInterface, createInterface as shimCreateInterface } from '../readline-interface.js'
import { attempt, seen } from './events-support.js'
import { type Readline, type Scenario, implementations, outcome, runBoth, settle, withTerm } from './readline-support.js'

/** Runs the scenario on both, requires equal transcripts and returns Node's, so a caller can also say what it holds. */
async function same (scenario: Scenario, term?: string | undefined): Promise<unknown[]> {
  const { node, shim } = await runBoth(scenario, term)
  expect(shim).toEqual(node)
  return node
}

const lines = (transcript: unknown[]): unknown[] => transcript.filter((entry) => Array.isArray(entry) && entry[0] === 'event' && entry[1] === 'line').map((entry) => (entry as unknown[])[2])

describe('line splitting', () => {
  it.each([
    ['\\n', 'one\ntwo\nthree\n'],
    ['\\r\\n', 'one\r\ntwo\r\nthree\r\n'],
    ['a lone \\r', 'one\rtwo\rthree\r'],
    ['\\r then text, and \\r\\n in one chunk', 'one\r\ntwo\rthree\n\nfour\r\n'],
    ['U+2028 and U+2029', 'one\u2028two\u2029three\n'],
    ['empty lines', '\n\n\r\n\r\r\n'],
    ['a last line without a newline', 'one\ntwo']
  ])('splits %s as Node does', async (_name, text) => {
    const transcript = await same(async (rigFor) => {
      const rig = rigFor()
      rig.listen('line', 'close')
      await rig.feed(text)
      rig.input.end()
      await settle()
    })
    expect(lines(transcript).length).toBeGreaterThan(0)
  })

  it('reads the lines of a chunk that ends in a \\r with the \\n in the next chunk as one ending, within crlfDelay', async () => {
    const transcript = await same(async (rigFor) => {
      const rig = rigFor()
      rig.listen('line')
      await rig.feed('a\r')
      await rig.feed('\nb\n')
    })
    expect(lines(transcript)).toEqual(['a', 'b'])
  })

  it('reads a \\r and a \\n that come further apart than the default crlfDelay as two endings, and as one with an infinite delay', async () => {
    const waiting = async (crlfDelay: number | undefined): Promise<unknown[]> => await same(async (rigFor) => {
      const rig = rigFor(crlfDelay === undefined ? {} : { options: { crlfDelay } })
      rig.listen('line')
      await rig.feed('a\r')
      await settle(150)
      await rig.feed('\nb\n')
    })
    expect(lines(await waiting(undefined))).toEqual(['a', '', 'b'])
    expect(lines(await waiting(Infinity))).toEqual(['a', 'b'])
    expect(lines(await waiting(1000))).toEqual(['a', 'b'])
    expect(lines(await waiting(5))).toEqual(['a', '', 'b'])
  })

  it('raises a crlfDelay below 100 to 100, and keeps a falsy one at the default', async () => {
    const transcript = await same(async (rigFor, log) => {
      for (const crlfDelay of [0, 1, 99, 100, 101, 5000, NaN, undefined, null as unknown as number, -5]) {
        log('crlfDelay', crlfDelay, rigFor({ options: { crlfDelay } }).rl.crlfDelay)
      }
    })
    expect(transcript).toContainEqual(['crlfDelay', 1, 100])
    expect(transcript).toContainEqual(['crlfDelay', 5000, 5000])
  })

  it('holds a multi-byte character cut between two chunks until it is whole', async () => {
    const euro = Buffer.from('\u20ac')
    const wide = Buffer.from('a\u{1f600}b\n')
    const transcript = await same(async (rigFor) => {
      const rig = rigFor()
      rig.listen('line')
      await rig.feed(Buffer.from('x'))
      await rig.feed(euro.subarray(0, 1))
      await rig.feed(euro.subarray(1, 2))
      await rig.feed(Buffer.concat([euro.subarray(2), Buffer.from('\n')]))
      await rig.feed(wide.subarray(0, 3))
      await rig.feed(wide.subarray(3))
    })
    expect(lines(transcript)).toEqual(['x\u20ac', 'a\u{1f600}b'])
  })

  it('answers the unfinished line on end, and nothing for an empty one', async () => {
    const transcript = await same(async (rigFor) => {
      const first = rigFor()
      first.listen('line', 'close')
      await first.feed('tail')
      first.input.end()
      await settle()
      const second = rigFor()
      second.listen('line', 'close')
      await second.feed('whole\n')
      second.input.end()
      await settle()
    })
    expect(lines(transcript)).toEqual(['tail', 'whole'])
  })

  it('takes string chunks as they are, and a chunk that holds several lines whole', async () => {
    const transcript = await same(async (rigFor) => {
      const rig = rigFor()
      rig.listen('line')
      rig.input.setEncoding('utf8')
      await rig.feed('a\nb\nc')
      await rig.feed('d\n')
    })
    expect(lines(transcript)).toEqual(['a', 'b', 'cd'])
  })

  it('splits a long line fed in small pieces', async () => {
    const text = `${'x'.repeat(5000)}\n${'y'.repeat(3)}\n`
    const transcript = await same(async (rigFor) => {
      const rig = rigFor()
      rig.listen('line')
      for (let at = 0; at < text.length; at += 777) await rig.feed(text.slice(at, at + 777))
    })
    expect(lines(transcript)).toEqual(['x'.repeat(5000), 'yyy'])
  })

  it('writes nothing to its output for a line it reads', async () => {
    const transcript = await same(async (rigFor) => {
      const rig = rigFor()
      rig.listen('line')
      await rig.feed('hello\n')
    })
    expect(transcript.filter((entry) => (entry as unknown[])[0] === 'out')).toEqual([])
  })

  it('reads the lines of write(data) as the input would carry them, and ignores a write of undefined', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('line')
      rig.rl.write('from write\nnext\n')
      rig.rl.write(undefined as unknown as string)
      rig.rl.write('part')
      rig.rl.write('ial\n')
      log('line_buffer', rig.rl._line_buffer, rig.rl.line)
    })
    expect(lines(transcript)).toEqual(['from write', 'next', 'partial'])
  })
})

describe('prompt, setPrompt, getPrompt, pause, resume, write and close', () => {
  it('writes the prompt to the output, and the prompt a question sets in place of it', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      log('default', rig.rl.getPrompt())
      rig.rl.prompt()
      rig.rl.setPrompt('$ ')
      log('set', rig.rl.getPrompt(), rig.rl._prompt)
      rig.rl.prompt()
      rig.rl.prompt(true)
      rig.rl._prompt = 'direct> '
      log('direct', rig.rl.getPrompt())
      rig.rl.prompt()
    })
    expect(transcript).toContainEqual(['out', '> '])
    expect(transcript).toContainEqual(['out', '$ '])
  })

  it('takes the prompt option, and none at all', async () => {
    await same(async (rigFor, log) => {
      for (const prompt of ['', 'q: ', undefined, 5 as unknown as string, null as unknown as string]) {
        const rig = rigFor({ options: { prompt } })
        log('prompt', rig.rl.getPrompt())
        log('prompt()', outcome(() => rig.rl.prompt()))
      }
    })
  })

  it('pauses and resumes the input, and says so with an event, once', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('pause', 'resume', 'close')
      log('initial', rig.rl.paused, rig.input.isPaused())
      log('pause', rig.rl.pause() === rig.rl, rig.rl.paused, rig.input.isPaused())
      log('pause again', rig.rl.pause(), rig.rl.paused)
      log('resume', rig.rl.resume() === rig.rl, rig.rl.paused, rig.input.isPaused())
      log('resume again', rig.rl.resume(), rig.rl.paused)
      log('prompt resumes', (rig.rl.pause(), rig.rl.prompt(), rig.rl.paused))
      log('write resumes', (rig.rl.pause(), rig.rl.write('x'), rig.rl.paused))
    })
    expect(transcript.filter((entry) => (entry as unknown[])[1] === 'pause').length).toBeGreaterThan(0)
  })

  it('closes once, stops reading, and refuses the calls that need an open interface with ERR_USE_AFTER_CLOSE', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('line', 'close', 'pause')
      await rig.feed('before\n')
      log('close', rig.rl.close(), rig.rl.closed)
      log('close twice', rig.rl.close())
      await rig.feed('after\n')
      log('listeners', rig.input.listenerCount('data'), rig.input.listenerCount('end'), rig.input.listenerCount('error'))
      for (const call of ['pause', 'resume', 'write', 'question'] as const) {
        log(call, outcome(() => (rig.rl[call] as (...args: unknown[]) => unknown)('q', () => {})))
      }
      log('prompt after close', outcome(() => rig.rl.prompt()))
      log('setPrompt after close', outcome(() => rig.rl.setPrompt('x')))
      log('getCursorPos', outcome(() => rig.rl.getCursorPos()))
    })
    expect(lines(transcript)).toEqual(['before'])
    const failure = transcript.find((entry) => Array.isArray(entry) && entry[0] === 'pause') as [string, { threw: { code: string, message: string } }]
    expect(failure[1].threw.code).toBe('ERR_USE_AFTER_CLOSE')
    expect(failure[1].threw.message).toBe('readline was closed')
  })

  it('closes with the input ending, once, whatever was pending', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('close', 'line')
      rig.input.end()
      await settle()
      log('closed', rig.rl.closed, rig.rl.close())
    })
  })

  it('reads an error of the input as an error of the interface, and a listener for it keeps the process alive', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('error', 'close')
      rig.input.emit('error', new Error('input failed'))
      log('open still', rig.rl.closed)
    })
  })

  it('closes when its signal aborts, before or after it is made', async () => {
    const transcript = await same(async (rigFor, log) => {
      const controller = new AbortController()
      const live = rigFor({ options: { signal: controller.signal } })
      live.listen('close')
      controller.abort()
      await settle()
      log('live', live.rl.closed)
      const early = rigFor({ options: { signal: AbortSignal.abort() } })
      early.listen('close')
      log('before the tick', early.rl.closed)
      await settle()
      log('after the tick', early.rl.closed)
    })
    expect(transcript).toContainEqual(['live', true])
    expect(transcript).toContainEqual(['after the tick', true])
  })

  it('removes the listener of its signal when it closes', async () => {
    await same(async (rigFor, log) => {
      const controller = new AbortController()
      const rig = rigFor({ options: { signal: controller.signal } })
      rig.rl.close()
      controller.abort()
      await settle()
      log('closed', rig.rl.closed)
    })
  })

  it('disposes with Symbol.dispose, which closes it', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('close')
      log('dispose', typeof rig.rl[Symbol.dispose], (rig.rl[Symbol.dispose] as () => void)(), rig.rl.closed)
      log('asyncDispose', typeof (rig.rl as unknown as Record<symbol, unknown>)[Symbol.asyncDispose])
    })
    expect(transcript).toContainEqual(['dispose', 'function', undefined, true])
  })
})

describe('question', () => {
  it('writes the query as the prompt, hands the next line to the callback, and restores the prompt', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('line')
      rig.rl.question('name? ', (answer: string) => { log('answer', answer, rig.rl.getPrompt()) })
      log('while asking', rig.rl.getPrompt(), rig.rl._questionCallback !== null)
      await rig.feed('Ada\nnext\n')
    })
    expect(transcript).toContainEqual(['answer', 'Ada', '> '])
    expect(lines(transcript)).toEqual(['next'])
  })

  it('takes the callback in the second place when there are no options, and options with a signal in the second', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.rl.question('one? ', (answer: string) => { log('one', answer) })
      await rig.feed('1\n')
      rig.rl.question('two? ', {}, (answer: string) => { log('two', answer) })
      await rig.feed('2\n')
      rig.rl.question('three? ', { signal: new AbortController().signal }, (answer: string) => { log('three', answer) })
      await rig.feed('3\n')
      rig.rl.question('four? ', null as never, (answer: string) => { log('four', answer) })
      await rig.feed('4\n')
    })
    expect(transcript).toContainEqual(['three', '3'])
  })

  it('does nothing for a question with no callback, and ignores options that are not an object', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      log('no callback', outcome(() => rig.rl.question('ignored? ')))
      log('options only', outcome(() => rig.rl.question('ignored? ', {})))
      log('string options', outcome(() => rig.rl.question('ignored? ', 'x' as never, () => {})))
      await rig.feed('a\n')
    })
  })

  it('writes the prompt again, and keeps the first callback, when a second question comes while one is pending', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.rl.question('first? ', (answer: string) => { log('first', answer) })
      rig.rl.question('second? ', (answer: string) => { log('second', answer) })
      log('prompt', rig.rl.getPrompt())
      await rig.feed('x\ny\n')
    })
    expect(transcript).toContainEqual(['first', 'x'])
  })

  it('refuses an aborted signal at once, and stops asking when it aborts during the question', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.rl.question('early? ', { signal: AbortSignal.abort() }, () => { log('early answered') })
      log('after early', rig.rl.getPrompt(), rig.rl._questionCallback)
      const controller = new AbortController()
      rig.rl.question('late? ', { signal: controller.signal }, (answer: string) => { log('late answered', answer) })
      controller.abort()
      log('after abort', rig.rl.getPrompt(), rig.rl._questionCallback)
      await rig.feed('line\n')
      rig.listen('line')
      await rig.feed('again\n')
      log('bad signal', outcome(() => rig.rl.question('bad? ', { signal: 5 as never }, () => {})))
    })
    expect(transcript).not.toContainEqual(['early answered'])
    expect(transcript).not.toContainEqual(['late answered', 'line'])
  })

  it('answers with a promise through util.promisify, and rejects with an AbortError when the signal aborts', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      const ask = promisify(rig.rl.question) as unknown as (query: string, options?: object) => Promise<string>
      log('custom', typeof (rig.rl.question as unknown as Record<symbol, unknown>)[Symbol.for('nodejs.util.promisify.custom')])
      const answer = ask.call(rig.rl, 'q? ')
      await rig.feed('yes\n')
      log('answer', await answer)
      const controller = new AbortController()
      const aborted = ask.call(rig.rl, 'q2? ', { signal: controller.signal })
      controller.abort(new Error('why'))
      log('aborted', await aborted.then(() => 'resolved', (error: unknown) => seen(error)))
      log('already aborted', await ask.call(rig.rl, 'q3? ', { signal: AbortSignal.abort('reason') }).then(() => 'resolved', (error: unknown) => seen(error)))
      const afterAnswer = new AbortController()
      const answered = ask.call(rig.rl, 'q4? ', { signal: afterAnswer.signal })
      await rig.feed('ok\n')
      log('answered', await answered)
      afterAnswer.abort()
    })
    expect(transcript).toContainEqual(['answer', 'yes'])
  })

  it('keeps a pending question when the interface closes, and never answers it', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('close')
      rig.rl.question('never? ', () => { log('answered') })
      rig.rl.close()
      await rig.feed('late\n')
      log('callback', rig.rl._questionCallback !== null, rig.rl.getPrompt())
    })
  })

  it('reads a question asked inside a line handler', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.rl.on('line', (line: string) => {
        log('line', line)
        rig.rl.question('inner? ', (answer: string) => { log('inner', answer) })
      })
      await rig.feed('a\nb\nc\n')
    })
  })
})

describe('the arguments of createInterface', () => {
  it('takes the positional form: input, output, completer, terminal', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor({ positional: {} })
      rig.listen('line')
      log('terminal', rig.rl.terminal, rig.rl.completer)
      await rig.feed('x\n')
      const other = rigFor({ positional: { completer: (line: string) => [[line], line], terminal: false } })
      log('completer', typeof other.rl.completer, other.rl.completer.length)
    })
  })

  it('wraps a synchronous completer, and keeps one that takes a callback', async () => {
    await same(async (rigFor, log) => {
      const sync = (line: string): [string[], string] => [[line], line]
      const callback = (line: string, done: (error: unknown, result: [string[], string]) => void): void => { done(null, [[line], line]) }
      for (const completer of [sync, callback]) {
        const rig = rigFor({ options: { completer } })
        log('length', rig.rl.completer.length, rig.rl.completer === completer)
        await new Promise<void>((resolve) => { rig.rl.completer('ab', (error: unknown, result: unknown) => { log('result', error, result); resolve() }) })
      }
    })
  })

  it.each([
    ['no argument', undefined],
    ['an empty options object', {}],
    ['a number', 5],
    ['null', null],
    ['an input with no on', { input: {} }],
    ['an input that is not an object', { input: 'text' }],
    ['a bad completer', { input: new PassThrough(), completer: 'x' }],
    ['a completer of an object', { input: new PassThrough(), completer: {} }],
    ['a bad tabSize: zero', { input: new PassThrough(), tabSize: 0 }],
    ['a bad tabSize: a fraction', { input: new PassThrough(), tabSize: 1.5 }],
    ['a bad tabSize: a string', { input: new PassThrough(), tabSize: '4' }],
    ['a bad tabSize: too large', { input: new PassThrough(), tabSize: 2 ** 32 }],
    ['a bad tabSize: negative', { input: new PassThrough(), tabSize: -1 }],
    ['a bad escapeCodeTimeout: Infinity', { input: new PassThrough(), escapeCodeTimeout: Infinity }],
    ['a bad escapeCodeTimeout: NaN', { input: new PassThrough(), escapeCodeTimeout: NaN }],
    ['a bad escapeCodeTimeout: a string', { input: new PassThrough(), escapeCodeTimeout: 'x' }],
    ['a bad signal', { input: new PassThrough(), signal: 5 }],
    ['a null signal', { input: new PassThrough(), signal: null }]
  ])('answers %s as Node does', (_name, argument) => {
    const results: Record<string, unknown> = {}
    for (const [name, impl] of implementations) {
      const options = typeof argument === 'object' && argument !== null && 'input' in argument ? { ...argument, input: new PassThrough() } : argument
      results[name] = attempt(() => { const rl = impl.createInterface(options as never); rl.close(); return 'made' })
    }
    expect(results.shim).toEqual(results.node)
  })

  // The history manager's own argument errors come from the package's `arg-errors`: Node's class, code and message, without
  // the code in brackets that Node puts in the first line of the stack and in `String(error)`.
  it.each([
    ['a bad historySize: a string', { historySize: 'x' }],
    ['a bad historySize: negative', { historySize: -1 }],
    ['a bad historySize: NaN', { historySize: NaN }],
    ['a bad history: a string', { history: 'x' }],
    ['a bad history: an object', { history: {} }]
  ])('answers %s with the class, code and message Node gives', (_name, argument) => {
    const results: Record<string, unknown> = {}
    for (const [name, impl] of implementations) {
      try { impl.createInterface({ input: new PassThrough(), ...argument } as never).close(); results[name] = 'made' } catch (error) {
        const { name: errorName, code, message } = error as { name: string, code: string, message: string }
        results[name] = { errorName, code, message, ctor: (error as object).constructor.name, instance: error instanceof TypeError || error instanceof RangeError }
      }
    }
    expect(results.shim).toEqual(results.node)
    expect(results.node).not.toBe('made')
  })

  it('throws a plain TypeError, with no code, when called with no argument, and ERR_INVALID_ARG_VALUE for a completer', () => {
    const results = implementations.map(([, impl]) => ({
      none: attempt(() => impl.createInterface(undefined as never)),
      completer: attempt(() => impl.createInterface({ input: new PassThrough(), completer: 'x' } as never))
    }))
    expect((results[0] as { none: { threw: { code?: string } } }).none.threw.code).toBeUndefined()
    expect((results[0] as { completer: { threw: { code: string } } }).completer.threw.code).toBe('ERR_INVALID_ARG_VALUE')
    expect(results[1]).toEqual(results[0])
  })

  it('writes historySize, history and removeHistoryDuplicates on the input stream, as Node does', () => {
    const seenOnInput = implementations.map(([, impl]) => {
      const input = new PassThrough()
      const history = ['b', 'a']
      impl.createInterface({ input, history, historySize: 7, removeHistoryDuplicates: true } as never).close()
      return { size: (input as unknown as { size: unknown }).size, history: (input as unknown as { history: unknown }).history === history, remove: (input as unknown as { removeHistoryDuplicates: unknown }).removeHistoryDuplicates }
    })
    expect(seenOnInput[0]).toEqual({ size: 7, history: true, remove: true })
    expect(seenOnInput[1]).toEqual(seenOnInput[0])
  })

  it('reads the history options through history, historyIndex, historySize and isFlushing', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor({ options: { history: ['two', 'one'], historySize: 5, removeHistoryDuplicates: true } })
      log('history', rig.rl.history, rig.rl.historyIndex, rig.rl.historySize, rig.rl.isFlushing)
      rig.rl.historyIndex = 1
      rig.rl.history = ['x']
      log('after', rig.rl.history, rig.rl.historyIndex)
      const defaults = rigFor()
      log('defaults', defaults.rl.history, defaults.rl.historyIndex, defaults.rl.historySize, defaults.rl.isFlushing)
    })
  })

  it('reads terminal from isTTY of the output when it is not given, and from the option when it is', async () => {
    await same(async (rigFor, log) => {
      for (const [options, isTTY] of [[{}, undefined], [{}, true], [{}, false], [{ terminal: true }, false], [{ terminal: false }, true], [{ terminal: 1 }, false], [{ terminal: '' }, true]] as const) {
        const rig = rigFor({ options: options as Record<string, unknown>, ...(isTTY === undefined ? {} : { isTTY }) })
        log('terminal', options, isTTY, rig.rl.terminal, 'cursor' in rig.rl, rig.rl.cursor)
      }
      const noOutput = rigFor({ noOutput: true })
      log('no output', noOutput.rl.terminal, noOutput.rl.output)
    })
  })

  it('has the fields Node has, in Node\'s order, and the same defaults', async () => {
    const transcript = await same(async (rigFor, log) => {
      const plain = rigFor()
      log('plain', Object.keys(plain.rl).filter((key) => !key.startsWith('_')), plain.rl.line, plain.rl.crlfDelay, plain.rl.escapeCodeTimeout, plain.rl.tabSize, plain.rl.isCompletionEnabled, plain.rl.columns)
      log('plain symbols', Object.getOwnPropertySymbols(plain.rl).map((symbol) => symbol.description).filter((name) => !['kCapture', 'shapeMode'].includes(name as string)))
      const terminal = rigFor({ options: { terminal: true, tabSize: 2, escapeCodeTimeout: 20 }, columns: 33 })
      log('terminal', Object.keys(terminal.rl).filter((key) => !key.startsWith('_')), terminal.rl.cursor, terminal.rl.columns, terminal.rl.tabSize, terminal.rl.escapeCodeTimeout)
      log('terminal symbols', Object.getOwnPropertySymbols(terminal.rl).map((symbol) => symbol.description).filter((name) => !['kCapture', 'shapeMode'].includes(name as string)))
    })
    expect(transcript.length).toBeGreaterThan(3)
  })
})

describe('the async iterator', () => {
  it('yields each line, ends when the input ends, and is the same iterator each time', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      const iterator = rig.rl[Symbol.asyncIterator]() as AsyncIterableIterator<string>
      log('same', rig.rl[Symbol.asyncIterator]() === iterator)
      rig.input.write('a\nb\nc')
      rig.input.end()
      const got: string[] = []
      for await (const line of rig.rl) got.push(line)
      log('lines', got)
    })
    expect(transcript).toContainEqual(['lines', ['a', 'b', 'c']])
  })

  it('stops with a break, which leaves the interface to close itself', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      rig.listen('close')
      // The iterator listens from the moment it is made, and the input hands its lines over as it is written.
      const iterator = rig.rl[Symbol.asyncIterator]()
      rig.input.write('a\nb\nc\n')
      const got: string[] = []
      for await (const line of { [Symbol.asyncIterator]: () => iterator }) {
        got.push(line)
        if (line === 'b') break
      }
      log('lines', got, rig.rl.closed)
      log('listeners of line', rig.rl.listenerCount('line'), rig.rl.listenerCount('close'))
    })
    expect(transcript).toContainEqual(['lines', ['a', 'b'], undefined])
  })

  it('rejects the read when the input errors', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      const reading = (async () => { const got: string[] = []; try { for await (const line of rig.rl) got.push(line) } catch (error) { return { got, error: seen(error) } } return { got } })()
      rig.input.write('a\n')
      await settle()
      rig.input.destroy(new Error('input broke'))
      log('result', await reading)
    })
    expect(transcript.length).toBeGreaterThan(0)
  })

  it('queues the lines that arrive before they are read, and pauses the input past 1024 of them', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor()
      const iterator = rig.rl[Symbol.asyncIterator]() as AsyncIterableIterator<string>
      rig.listen('pause', 'resume')
      rig.rl.write(`${Array.from({ length: 1030 }, (_, index) => String(index)).join('\n')}\n`)
      log('paused', rig.rl.paused)
      const first = await iterator.next()
      log('first', first)
      let count = 1
      while (!(await iterator.next()).done && ++count < 1030) { /* drain */ }
      log('drained', count, rig.rl.paused)
      rig.rl.close()
      log('done', await iterator.next())
    })
    expect(transcript).toContainEqual(['paused', true])
  })

  it('ends for await once the interface closes', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      const reading = (async () => { const got: string[] = []; for await (const line of rig.rl) got.push(line); return got })()
      rig.input.write('one\n')
      await settle()
      rig.rl.close()
      log('got', await reading)
    })
  })

  it('is read by events.once(rl, "close") and by events.once(rl, "line")', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor()
      const line = once(rig.rl, 'line')
      const close = once(rig.rl, 'close')
      rig.input.write('hello\n')
      log('line', await line)
      rig.input.end()
      log('close', await close)
    })
  })
})

describe('the shape of Interface', () => {
  const describeFunction = (value: unknown): unknown => {
    const fn = value as Function & Record<string | symbol, unknown>
    return { name: fn.name, length: fn.length, type: typeof fn, isClass: /^class/.test(Function.prototype.toString.call(fn)), hasPrototype: 'prototype' in fn }
  }

  it('is a function with Node\'s name and length, callable without new', () => {
    for (const [, impl] of implementations) {
      expect(describeFunction(impl.Interface)).toEqual({ name: 'Interface', length: 4, type: 'function', isClass: false, hasPrototype: true })
      const input = new PassThrough()
      const rl = (impl.Interface as unknown as (options: object) => nodeReadline.Interface)({ input })
      expect(rl).toBeInstanceOf(impl.Interface)
      expect(Object.getPrototypeOf(rl)).toBe(impl.Interface.prototype)
      rl.close()
      expect(impl.createInterface({ input: new PassThrough() })).toBeInstanceOf(impl.Interface)
    }
  })

  it('has the 33 own properties on its prototype that Node has, with the same attributes', () => {
    const shapeOf = (impl: Readline): unknown => {
      const proto = impl.Interface.prototype as object
      const entries = (key: string | symbol): unknown => {
        const descriptor = Object.getOwnPropertyDescriptor(proto, key) as PropertyDescriptor
        return [
          typeof descriptor.value === 'function' ? 'function' : typeof descriptor.value,
          typeof descriptor.get,
          typeof descriptor.set,
          descriptor.enumerable,
          descriptor.configurable,
          descriptor.writable,
          typeof descriptor.value === 'function' ? descriptor.value.name : undefined,
          typeof descriptor.value === 'function' ? descriptor.value.length : undefined
        ]
      }
      return {
        names: Object.getOwnPropertyNames(proto),
        names_shape: Object.getOwnPropertyNames(proto).map(entries),
        symbols: Object.getOwnPropertySymbols(proto).map((symbol) => symbol.description),
        symbols_shape: Object.getOwnPropertySymbols(proto).map(entries)
      }
    }
    const node = shapeOf(nodeReadline) as { names: string[] }
    expect(node.names).toHaveLength(33)
    expect(shapeOf(shimReadline as unknown as Readline)).toEqual(node)
  })

  it('inherits from the base class of the internal module, then from a plain constructor, then from EventEmitter', () => {
    const chain = (impl: Readline): unknown => {
      const out: unknown[] = []
      let proto: object | null = impl.Interface.prototype
      while (proto !== null) {
        out.push({ ctor: (proto as { constructor: Function }).constructor.name, own: Object.getOwnPropertyNames(proto).length, symbols: Object.getOwnPropertySymbols(proto).length })
        proto = Object.getPrototypeOf(proto)
      }
      return out
    }
    expect(chain(shimReadline as unknown as Readline)).toEqual(chain(nodeReadline))
    for (const [, impl] of implementations) {
      const base = Object.getPrototypeOf(impl.Interface) as Function
      expect(base.name).toBe('Interface')
      expect(/^class/.test(Function.prototype.toString.call(base))).toBe(true)
      const constructor = Object.getPrototypeOf(base) as Function
      expect(constructor.name).toBe('InterfaceConstructor')
      expect(/^class/.test(Function.prototype.toString.call(constructor))).toBe(false)
    }
  })

  it('carries the symbol-keyed methods on the base class and the underscore names on the function, as the same functions', () => {
    for (const [, impl] of implementations) {
      const proto = impl.Interface.prototype as unknown as Record<string | symbol, unknown>
      const base = Object.getPrototypeOf(proto) as Record<string | symbol, unknown>
      expect(Object.getOwnPropertyNames(base)).toEqual(['constructor', 'columns', 'setPrompt', 'getPrompt', 'setupHistoryManager', 'prompt', 'close', 'pause', 'resume', 'write', 'clearLine', 'getCursorPos'])
      expect(Object.getOwnPropertySymbols(base)).toHaveLength(41)
      const symbolOf = (name: string): symbol => Object.getOwnPropertySymbols(base).find((symbol) => symbol.description === name) as symbol
      for (const name of ['_line', '_ttyWrite', '_refreshLine', '_getDisplayPos', '_moveCursor']) expect(proto[name]).toBe(base[symbolOf(name)])
      expect(proto._getCursorPos).toBe(base.getCursorPos)
    }
  })

  it('reads and replaces an underscore method through the symbol-keyed one, as the legacy interface did', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor({ options: { terminal: true }, columns: 20 })
      const seenCalls: string[] = []
      const original = rig.rl._refreshLine
      rig.rl._refreshLine = function (this: unknown) { seenCalls.push('refresh'); return (original as () => void).call(this) }
      rig.rl.write('a')
      rig.rl.write('b', { name: 'left' })
      log('calls', seenCalls.length > 0, rig.rl.line, rig.rl.cursor)
      log('underscore fields', rig.rl._prompt, rig.rl._sawReturnAt, rig.rl._sawKeyPress, rig.rl._line_buffer, rig.rl._oldPrompt, rig.rl._questionCallback, rig.rl._previousKey !== undefined)
      rig.rl._prompt = 'new> '
      log('prompt', rig.rl.getPrompt())
    })
  })

  it('is subclassed with util.inherits and Interface.call(this), as repl does, and in a class', async () => {
    for (const [, impl] of implementations) {
      function Legacy (this: unknown, options: object): void { Reflect.apply(impl.Interface, this, [options]) }
      Object.setPrototypeOf(Legacy.prototype, impl.Interface.prototype)
      Object.setPrototypeOf(Legacy, impl.Interface)
      const legacy = new (Legacy as unknown as new (options: object) => nodeReadline.Interface)({ input: new PassThrough() })
      expect(legacy).toBeInstanceOf(impl.Interface)
      expect(legacy.getPrompt()).toBe('> ')
      legacy.close()
      class Derived extends (impl.Interface as unknown as new (options: object) => nodeReadline.Interface) { }
      const derived = new Derived({ input: new PassThrough() })
      expect(derived).toBeInstanceOf(impl.Interface)
      derived.close()
    }
  })

  it('exports the same eight names as Node, in Node\'s order, as plain data of the module object', () => {
    const shape = (impl: Readline): unknown => Object.getOwnPropertyNames(impl).map((name) => {
      const descriptor = Object.getOwnPropertyDescriptor(impl, name) as PropertyDescriptor
      return [name, typeof descriptor.value, descriptor.enumerable, descriptor.writable, descriptor.configurable, typeof descriptor.get]
    })
    const node = shape(nodeReadline) as Array<[string, string, boolean, boolean, boolean, string]>
    const shim = shape(shimReadline as unknown as Readline) as typeof node
    // `promises` is the module of readline/promises, which a later part of this category adds.
    expect(shim.filter(([name]) => name !== 'promises')).toEqual(node.filter(([name]) => name !== 'promises'))
    expect(Object.keys(shimReadline)).toEqual(Object.keys(nodeReadline).filter((name) => name !== 'promises'))
  })

  it('is the module\'s own Interface and createInterface that the interface file exports', () => {
    expect(shimReadline.Interface).toBe(ShimInterface)
    expect(shimReadline.createInterface).toBe(shimCreateInterface)
    expect((shimReadline as unknown as { nothingLikeThis?: unknown }).nothingLikeThis).toBeUndefined()
  })
})

describe('TERM=dumb', () => {
  it('writes the prompt as is, and takes a line from the keys without editing it', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor({ options: { terminal: true }, columns: 40 })
      rig.listen('line')
      rig.rl.prompt()
      for (const char of 'hi') rig.rl.write(char)
      rig.rl.write(null as never, { name: 'return' })
      rig.rl.write('x')
      rig.rl.write(null as never, { ctrl: true, name: 'd' })
      log('closed', rig.rl.closed)
    }, 'dumb')
    expect(transcript).toContainEqual(['closed', true])
  })
})

describe('what an app sees through withTerm', () => {
  it('leaves TERM as it found it', async () => {
    const before = process.env.TERM
    await withTerm('vt100', () => { expect(process.env.TERM).toBe('vt100') })
    expect(process.env.TERM).toBe(before)
  })
})
