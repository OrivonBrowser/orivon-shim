// `readline.Interface` in terminal mode: the keys, the redraw sequences it writes, history, completion, the cursor over
// wide characters. Every scenario runs on Node 24.11.1's own `readline` and on the page's over the same bytes, and the
// transcripts (what was written to the output, each event, what the interface holds after each step) must be equal.

import { describe, expect, it } from 'vitest'
import nodeReadline from 'node:readline'
import nodePromises from 'node:readline/promises'
import shimReadline from '../readline.js'
import shimPromises from '../readline-promises.js'
import { type Readline, type Rig, type Scenario, implementations, makeRig, outcome, runBoth, settle, withTerm } from './readline-support.js'

async function same (scenario: Scenario, term?: string | undefined): Promise<unknown[]> {
  const { node, shim } = await runBoth(scenario, term)
  expect(shim).toEqual(node)
  return node
}

const KEY = {
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', home: '\x1b[H', end: '\x1b[F', delete: '\x1b[3~',
  backspace: '\x7f', enter: '\r', newline: '\n', tab: '\t', ctrlLeft: '\x1b[1;5D', ctrlRight: '\x1b[1;5C',
  ctrlDelete: '\x1b[3;5~', metaB: '\x1bb', metaF: '\x1bf', metaD: '\x1bd', metaY: '\x1by', metaBackspace: '\x1b\x7f',
  metaDelete: '\x1b[3;3~', escape: '\x1b',
  ctrl: (letter: string) => String.fromCharCode(letter.toUpperCase().charCodeAt(0) - 64),
  undo: '\x1f', redo: '\x1e'
}

type Step = string | { wait: number } | ((rig: Rig, log: (...entry: unknown[]) => void) => void | Promise<void>)

/** What the interface holds, noted after a step. */
function state (rig: Rig, log: (...entry: unknown[]) => void, label: string): void {
  log('state', label, rig.rl.line, rig.rl.cursor, rig.rl.getCursorPos(), rig.rl.prevRows, rig.rl.historyIndex, rig.rl.history.slice(), rig.rl.closed, rig.rl.paused)
}

async function play (rig: Rig, log: (...entry: unknown[]) => void, steps: Step[], observe = true): Promise<void> {
  let index = 0
  for (const step of steps) {
    if (typeof step === 'string') await rig.feed(step)
    else if (typeof step === 'function') await step(rig, log)
    else await settle(step.wait)
    if (observe && !rig.rl.closed) state(rig, log, `step ${index}`)
    index++
  }
}

const terminal = (options: Record<string, unknown> = {}, columns: number | undefined = 80): { options: Record<string, unknown>, columns?: number } =>
  columns === undefined ? { options: { terminal: true, ...options } } : { options: { terminal: true, ...options }, columns }

/** `process.platform` and `process.kill` as given for the length of `run`. */
async function withProcess (platform: string, kill: unknown, run: () => Promise<void>): Promise<void> {
  const original = { platform: Object.getOwnPropertyDescriptor(process, 'platform')!, kill: Object.getOwnPropertyDescriptor(process, 'kill')! }
  Object.defineProperty(process, 'platform', { configurable: true, enumerable: true, writable: true, value: platform })
  Object.defineProperty(process, 'kill', { configurable: true, enumerable: true, writable: true, value: kill })
  try { await run() } finally {
    // orivon:locked-global -- puts back the descriptors process.platform and process.kill had, a test's own process and not a page's global
    Object.defineProperty(process, 'platform', original.platform)
    // orivon:locked-global -- puts back the descriptors process.platform and process.kill had, a test's own process and not a page's global
    Object.defineProperty(process, 'kill', original.kill)
  }
}

const lines = (transcript: unknown[]): unknown[] => transcript.filter((entry) => Array.isArray(entry) && entry[0] === 'event' && entry[1] === 'line').map((entry) => (entry as unknown[])[2])

describe('typing in terminal mode', () => {
  it('echoes the characters, submits the line on enter, and starts the next one', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('line')
      rig.rl.prompt()
      await play(rig, log, ['hel', 'lo', KEY.enter, 'second', KEY.newline, 'third', KEY.enter])
    })
    expect(lines(transcript)).toEqual(['hello', 'second', 'third'])
    expect(transcript).toContainEqual(['setRawMode', true])
  })

  it('reads \\r\\n as one line ending, and a \\r followed by a \\n much later as two', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('line')
      await play(rig, log, ['one\r\ntwo\r\n', 'three\r', { wait: 130 }, '\n', 'four\r'])
    })
    expect(lines(transcript)).toEqual(['one', 'two', 'three', '', 'four'])
  })

  it('inserts text in the middle of the line and moves the cursor with the arrows, Home and End', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, ['abcdef', KEY.left, KEY.left, 'XY', KEY.home, '1', KEY.end, '2', KEY.right, KEY.left, KEY.left, KEY.delete, KEY.backspace, KEY.backspace])
    })
  })

  it('moves and edits with the control keys', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, [
        'one two three', KEY.ctrl('a'), KEY.ctrl('e'), KEY.ctrl('b'), KEY.ctrl('b'), KEY.ctrl('f'), KEY.ctrl('h'), KEY.ctrl('a'),
        KEY.ctrl('d'), KEY.ctrl('k'), 'again here', KEY.ctrl('u'), KEY.ctrl('y'), KEY.ctrl('y'), KEY.ctrl('w'), KEY.ctrl('l')
      ])
    })
  })

  it('moves and deletes by words, with the control and meta keys', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, [
        'alpha, beta  gamma delta', KEY.ctrlLeft, KEY.ctrlLeft, KEY.ctrlRight, KEY.metaB, KEY.metaB, KEY.metaF, KEY.metaF, KEY.metaF,
        KEY.ctrlLeft, KEY.ctrlDelete, KEY.metaD, KEY.metaBackspace, KEY.metaDelete, KEY.ctrl('w'), KEY.end, KEY.ctrlLeft, KEY.metaBackspace
      ])
    })
  })

  it('keeps a kill ring: yank, and meta-y cycles through the older kills', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, [
        'first', KEY.ctrl('u'), 'second', KEY.ctrl('u'), 'third', KEY.ctrl('u'), KEY.ctrl('y'), KEY.metaY, KEY.metaY, KEY.metaY, KEY.metaY,
        'x', KEY.metaY, KEY.ctrl('y'), KEY.ctrl('a'), KEY.ctrl('k'), KEY.ctrl('k'), KEY.ctrl('y')
      ])
    })
  })

  it('undoes and redoes the edits it keeps a stack of', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, ['abc', KEY.backspace, 'xyz', KEY.undo, KEY.undo, KEY.undo, KEY.redo, KEY.redo, KEY.undo, KEY.redo, KEY.redo, KEY.redo, KEY.undo, KEY.undo, KEY.undo, KEY.undo, KEY.undo])
    })
  })

  it('takes the keys the interface does not bind as text, and the ones it ignores as nothing', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, ['a', '\x1b[11~', '\x1bOP', KEY.ctrl('q'), KEY.ctrl('g'), '\x1b[5~', '\x1b[2~', '\u00e9', '\u00fc', '\x1b[1;2A', 'b', KEY.escape, { wait: 30 }, 'c'])
    })
  })

  it('holds a lone escape for escapeCodeTimeout, then ignores it, and reads an escape sequence cut in two', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ escapeCodeTimeout: 15 }))
      await play(rig, log, ['a', KEY.escape, { wait: 40 }, 'b', '\x1b', '[D', 'c', '\x1b[', { wait: 40 }, 'd'])
    })
  })

  it('writes a surrogate pair typed in two chunks as one character', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal(), )
      const smile = Buffer.from('\u{1f600}')
      await play(rig, log, ['a', (r) => { r.input.write(smile.subarray(0, 2)) }, { wait: 5 }, (r) => { r.input.write(smile.subarray(2)) }, { wait: 5 }, KEY.left, KEY.left, KEY.backspace, KEY.end, KEY.backspace])
    })
  })

  it('reads a write() of text with line endings as typed lines, and write(null, key) as that key', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('line')
      rig.rl.write('first\nsecond\r\nthird')
      state(rig, log, 'after write')
      rig.rl.write(null as never, { ctrl: true, name: 'u' })
      state(rig, log, 'after ctrl-u')
      rig.rl.write('abc')
      rig.rl.write(null as never, { name: 'left' })
      rig.rl.write(null as never, { name: 'return' })
      rig.rl.write(undefined as never, { name: 'return' })
      rig.rl.write('tail\u2028more\u2029end')
      state(rig, log, 'at the end')
      log('closed write', outcome(() => { rig.rl.close(); return rig.rl.write('x') }))
    })
    expect(lines(transcript)).toEqual(['first', 'second', 'abc', '', 'tail', 'more'])
  })
})

describe('history', () => {
  it('walks back and forward through the lines it submitted', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('line')
      await play(rig, log, ['one\r', 'two\r', 'three\r', KEY.up, KEY.up, KEY.up, KEY.up, KEY.down, KEY.down, KEY.down, KEY.down, KEY.ctrl('p'), KEY.ctrl('p'), KEY.ctrl('n'), KEY.enter])
    })
    expect(lines(transcript).slice(-1)).toEqual(['three'])
  })

  it('keeps historySize lines, from an initial history, and drops the duplicates it is asked to', async () => {
    await same(async (rigFor, log) => {
      for (const options of [{ historySize: 2 }, { historySize: 0 }, { history: ['b', 'a'], historySize: 3 }, { removeHistoryDuplicates: true }, { removeHistoryDuplicates: false }, { history: ['x'] }]) {
        const rig = rigFor(terminal(options))
        await play(rig, log, ['one\r', 'two\r', 'one\r', 'three\r', 'two\r', ''])
        log('history', options, rig.rl.history.slice(), rig.rl.historySize, rig.rl.historyIndex)
        rig.rl.close()
      }
    })
  })

  it('does not record an empty line, and does not record lines of a non-terminal interface', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, ['\r', '\r', 'a\r', '\r', 'a\r'])
      log('terminal history', rig.rl.history.slice())
      const plain = rigFor({ options: { history: ['seed'] } })
      await plain.feed('plain line\n')
      log('plain history', plain.rl.history.slice())
    })
  })

  it('searches the history for the lines that start with what is typed, and goes back to it', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ history: ['git status', 'ls -la', 'git push', 'echo hi', 'git pull'] }))
      await play(rig, log, ['git', KEY.up, KEY.up, KEY.up, KEY.up, KEY.up, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.ctrl('a'), 'zz', KEY.up, KEY.ctrl('p'), KEY.down])
    })
  })

  it('reads a history array that the app changed, and an index it set', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, [(r) => { r.rl.history = ['y', 'x'] }, KEY.up, KEY.up, KEY.up, (r) => { r.rl.historyIndex = 0 }, KEY.down, KEY.up])
    })
  })
})

describe('the screen', () => {
  it('redraws the line with the prompt, and keeps the cursor where it was', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor({ ...terminal({ prompt: '$ ' }), columns: 40 })
      rig.rl.prompt()
      await play(rig, log, ['hello', KEY.left, KEY.left, 'X', (r) => { r.rl.prompt(true) }, (r) => { r.rl.prompt() }, (r) => { r.rl.setPrompt('new> '); r.rl.prompt() }])
    })
    expect(transcript).toContainEqual(['out', '$ '])
  })

  it('wraps a line longer than the columns, and moves between its rows', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({}, 10))
      await play(rig, log, ['abcdefghijklmnopqrstuvwxyz', KEY.left, KEY.left, KEY.home, KEY.end, KEY.ctrl('a'), 'Q', KEY.backspace, KEY.ctrl('e'), KEY.ctrl('k')])
    })
  })

  it('writes the same when the line fills a row exactly, and when the prompt does', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor({ ...terminal({ prompt: '12345678' }), columns: 10 })
      rig.rl.prompt()
      await play(rig, log, ['a', 'b', 'c', KEY.backspace, KEY.backspace, 'xyzxyz', KEY.left])
    })
  })

  it('has no columns on an output without them: the line never wraps', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({}, undefined))
      await play(rig, log, ['x'.repeat(300), KEY.left, KEY.backspace])
      log('columns', rig.rl.columns, rig.rl.getCursorPos())
    })
  })

  it('works without an output', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor({ options: { terminal: true }, noOutput: true })
      rig.listen('line')
      rig.rl.prompt()
      await play(rig, log, ['abc', KEY.left, KEY.enter])
      log('columns', rig.rl.columns, rig.rl.getCursorPos())
    })
  })

  it('redraws when the output resizes, and stops listening when it closes', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({}, 20))
      await play(rig, log, ['hello world, this is long', (r) => { (r.output as unknown as { columns: number }).columns = 8; r.output?.emit('resize') }])
      log('listeners', rig.output?.listenerCount('resize'))
      rig.rl.close()
      log('listeners after close', rig.output?.listenerCount('resize'), rig.input.listenerCount('keypress'), rig.input.listenerCount('end'))
    })
  })

  it('clears the screen on ctrl-l and writes the cursor movement as a function of the key', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, ['abc', KEY.ctrl('l'), KEY.left, KEY.ctrl('b'), KEY.ctrl('f'), KEY.home])
    })
    expect(transcript).toContainEqual(['out', '\x1b[1;1H'])
  })

  it('does not draw a prompt on a dumb terminal, and takes the line from the keys as they are', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('line')
      rig.rl.prompt()
      await play(rig, log, ['abc', KEY.left, KEY.backspace, KEY.enter, 'def\r', KEY.ctrl('c')])
    }, 'dumb')
  })
})

describe('what the interface does with the input and signals', () => {
  it('closes on ctrl-d with an empty line, deletes to the right otherwise', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('close', 'line')
      await play(rig, log, ['ab', KEY.left, KEY.ctrl('d'), KEY.ctrl('d'), KEY.ctrl('u'), KEY.ctrl('d')])
      log('listeners', rig.input.listenerCount('keypress'), rig.input.listenerCount('data'))
    })
    expect(transcript).toContainEqual(['setRawMode', false])
  })

  it('emits SIGINT when it has a listener, and closes on ctrl-c when it has not', async () => {
    const transcript = await same(async (rigFor, log) => {
      const withListener = rigFor(terminal())
      withListener.listen('SIGINT', 'close')
      await play(withListener, log, ['a', KEY.ctrl('c'), 'b', KEY.ctrl('c')])
      const without = rigFor(terminal())
      without.listen('close')
      await play(without, log, ['a', KEY.ctrl('c')])
      log('closed', without.rl.closed)
    })
    expect(transcript).toContainEqual(['closed', true])
  })

  // Both interfaces read `process.platform`: Node's own on a Windows host would answer `win32` and do nothing on ctrl-z, where a
  // page's `process` is Linux's, so the process is Linux's for the length of the case.
  it('emits SIGTSTP when it has a listener, on ctrl-z', async () => {
    let transcript: unknown[] = []
    await withProcess('linux', process.kill, async () => {
      transcript = await same(async (rigFor, log) => {
        const rig = rigFor(terminal())
        rig.listen('SIGTSTP')
        await play(rig, log, ['a', KEY.ctrl('z'), 'b'])
      })
    })
    expect(transcript).toContainEqual(['event', 'SIGTSTP'])
  })

  // Node on Linux and macOS stops its own process here, which a test beside Node cannot do. Node on Windows does nothing,
  // so Node's interface is run with `process.platform` set to `win32` and the page's with the platform it has, and a
  // `process.kill` that records its calls (a page has none at all, so that case is run as well) is what keeps either from
  // stopping this process.
  describe.each([
    ['readline', nodeReadline as unknown as Readline, shimReadline as unknown as Readline],
    ['readline/promises', nodePromises as unknown as Readline, shimPromises as unknown as Readline]
  ])('ctrl-z with no SIGTSTP listener, in %s', (_name, nodeImpl, shimImpl) => {
    /** Types into a terminal interface across three ctrl-z, and says what it did and what it left. */
    async function typeAcrossCtrlZ (impl: Readline, platform: string, kill: unknown): Promise<{ log: unknown[], line: string, cursor: number, raw: unknown[], killed: unknown[][], sigcont: number[], error?: string }> {
      const log: unknown[] = []
      const killed: unknown[][] = []
      const sigcont = [process.listenerCount('SIGCONT')]
      let line = ''
      let cursor = -1
      let raw: unknown[] = []
      let error: string | undefined
      await withTerm('xterm', async () => {
        await withProcess(platform, kill === undefined ? undefined : (...args: unknown[]) => { killed.push(args); return true }, async () => {
          const rig = makeRig(impl, { options: { terminal: true }, columns: 80 }, log)
          rig.listen('SIGCONT', 'close', 'line')
          try {
            for (const step of ['ab', KEY.ctrl('z'), 'cd', KEY.ctrl('z'), KEY.left, 'X', KEY.ctrl('z')]) await rig.feed(step)
          } catch (caught) { error = String(caught) }
          line = rig.rl.line
          cursor = rig.rl.cursor
          raw = log.filter((entry) => Array.isArray(entry) && entry[0] === 'setRawMode')
          sigcont.push(process.listenerCount('SIGCONT'))
          try { await rig.feed(KEY.enter) } catch (caught) { error ??= String(caught) }
          rig.rl.close()
        })
      })
      return { log, line, cursor, raw, killed, sigcont, ...(error === undefined ? {} : { error }) }
    }

    it.each([['a process.kill that records its calls', true], ['no process.kill, as on a page', undefined]])('does what Node does on Windows, with %s', async (_label, kill) => {
      const windows = await typeAcrossCtrlZ(nodeImpl, 'win32', kill)
      const page = await typeAcrossCtrlZ(shimImpl, 'linux', kill)
      expect(windows.error).toBeUndefined()
      expect(page.error).toBeUndefined()
      // The line goes on being edited, raw mode is asked for once and never given back, nothing is asked of the process
      // and no listener is left on it.
      expect([page.line, page.cursor]).toEqual(['abcXd', 4])
      expect(page.raw).toEqual([['setRawMode', true]])
      expect(page.killed).toEqual([])
      expect(page.sigcont[1]).toBe(page.sigcont[0])
      expect(page.log).toContainEqual(['event', 'line', 'abcXd'])
      expect(page).toEqual(windows)
    })
  })

  it('answers the end of its input with the line it holds, then closes', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      rig.listen('line', 'close')
      await play(rig, log, ['unfinished', (r) => { r.input.end() }, { wait: 10 }], false)
      const empty = rigFor(terminal())
      empty.listen('line', 'close')
      empty.input.end()
      await settle()
    })
    expect(lines(transcript)).toEqual(['unfinished'])
  })

  it('asks the input for raw mode when it opens and gives it back when it closes, and survives an input without it', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      log('raw', (rig.input as unknown as { isRaw: boolean }).isRaw)
      rig.rl.close()
      log('raw after', (rig.input as unknown as { isRaw: boolean }).isRaw)
      const bare = rigFor(terminal())
      ;(bare.input as unknown as { setRawMode?: unknown }).setRawMode = undefined
      bare.rl.close()
      log('bare closed', bare.rl.closed)
    })
    expect(transcript).toContainEqual(['raw', true])
  })

  it('answers a question on the terminal, writing the query as the prompt, and the old prompt back after', async () => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ prompt: '>> ' }))
      rig.listen('line')
      rig.rl.question('name? ', (answer: string) => { log('answer', answer, rig.rl.getPrompt()) })
      await play(rig, log, ['Ada', KEY.enter, 'later', KEY.enter])
    })
    expect(transcript).toContainEqual(['answer', 'Ada', '>> '])
    expect(lines(transcript)).toEqual(['later'])
  })
})

describe('tab completion', () => {
  const words = ['alpha', 'alphabet', 'beta', 'betamax', 'gamma']
  const sync = (line: string): [string[], string] => {
    const hits = words.filter((word) => word.startsWith(line))
    return [hits, line]
  }
  const callback = (line: string, done: (error: unknown, result: [string[], string]) => void): void => { setImmediate(() => { done(null, sync(line)) }) }
  const failing = (_line: string, done: (error: unknown, result: unknown) => void): void => { done(new RangeError('nope'), undefined) }

  it.each([
    ['a synchronous completer', sync],
    ['a completer with a callback', callback]
  ])('completes with %s: a single match, a common prefix, a list in columns, and nothing', async (_name, completer) => {
    const transcript = await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ completer }, 40))
      await play(rig, log, ['gam', KEY.tab, { wait: 15 }, KEY.ctrl('u'), 'be', KEY.tab, { wait: 15 }, KEY.tab, { wait: 15 }, KEY.tab, { wait: 15 }, KEY.ctrl('u'), 'zzz', KEY.tab, { wait: 15 }, KEY.tab, { wait: 15 }, KEY.ctrl('u'), KEY.tab, { wait: 15 }, KEY.tab, { wait: 15 }])
    })
    expect(transcript.some((entry) => Array.isArray(entry) && entry[0] === 'out' && String(entry[1]).includes('alphabet'))).toBe(true)
  })

  it('prints the list of matches in as many columns as fit, and one column when the output has no width', async () => {
    const many = Array.from({ length: 23 }, (_, index) => `item-${index}`)
    const completer = (line: string): [string[], string] => [many.filter((word) => word.startsWith(line)), line]
    await same(async (rigFor, log) => {
      for (const columns of [80, 30, 5, undefined]) {
        const rig = rigFor(terminal({ completer }, columns))
        await play(rig, log, ['item', KEY.tab, { wait: 10 }, KEY.tab, { wait: 10 }])
        rig.rl.close()
      }
    })
  })

  it('aligns the columns by the width of the wide characters among the matches', async () => {
    const wide = ['\u4e2d\u6587', 'abc', '\u{1f600}x', 'e\u0301', 'z']
    const completer = (): [string[], string] => [wide, '']
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ completer }, 12))
      await play(rig, log, [KEY.tab, { wait: 10 }, KEY.tab, { wait: 10 }])
    })
  })

  it('writes the error of a completer that fails, and carries on', async () => {
    // The text after the error's name is `util.inspect`'s: with its stack in Node, so each implementation is read for what it names.
    const written = (transcript: unknown[]): string[] => transcript.filter((entry) => Array.isArray(entry) && entry[0] === 'out' && String(entry[1]).startsWith('Tab completion error:')).map((entry) => String((entry as unknown[])[1]))
    const { node, shim } = await runBoth(async (rigFor, log) => {
      const rig = rigFor(terminal({ completer: failing }))
      await play(rig, log, ['x', KEY.tab, { wait: 10 }, 'y'])
    })
    for (const transcript of [node, shim]) {
      expect(written(transcript)).toHaveLength(1)
      expect(written(transcript)[0]).toContain('RangeError: nope')
    }
    const withoutError = (transcript: unknown[]): unknown[] => transcript.filter((entry) => !(Array.isArray(entry) && entry[0] === 'out' && String(entry[1]).startsWith('Tab completion error:')))
    expect(withoutError(shim)).toEqual(withoutError(node))
  })

  it('pauses the input while the completer works, and resumes it after', async () => {
    await same(async (rigFor, log) => {
      const completer = (line: string, done: (error: unknown, result: [string[], string]) => void): void => {
        log('completing', line)
        setTimeout(() => { done(null, [['abc'], line]) }, 10)
      }
      const rig = rigFor(terminal({ completer }))
      rig.listen('pause', 'resume')
      await play(rig, log, ['a', KEY.tab, (r, l) => { l('paused during', r.rl.paused) }, { wait: 30 }])
    })
  })

  it('types a tab as the text it is, when there is no completer, and a pasted tab does not complete', async () => {
    await same(async (rigFor, log) => {
      const plain = rigFor(terminal())
      await play(plain, log, ['a', KEY.tab, 'b'])
      const completing = rigFor(terminal({ completer: sync }))
      await play(completing, log, ['a\tb'])
    })
  })
})

describe('tabs and tabSize', () => {
  it.each([8, 4, 1, 3])('places the cursor after tabs for a tabSize of %d', async (tabSize) => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ tabSize }, 30))
      for (const text of ['a\tb', '\t\t', 'abc\tdefgh\ti', 'x'.repeat(28) + '\ty']) {
        rig.rl.line = text
        rig.rl.cursor = text.length
        log('pos', tabSize, text, rig.rl.getCursorPos(), rig.rl._getDisplayPos(text))
      }
    })
  })
})

describe('multi-line lines, as the REPL holds them', () => {
  const symbolOf = (rl: object, description: string): symbol => {
    for (let proto = Object.getPrototypeOf(rl) as object | null; proto !== null; proto = Object.getPrototypeOf(proto) as object | null) {
      const found = Object.getOwnPropertySymbols(proto).find((symbol) => symbol.description === description)
      if (found !== undefined) return found
    }
    throw new Error(`no ${description}`)
  }
  const internal = (rl: object, description: string): ((...args: unknown[]) => unknown) => (rl as Record<symbol, (...args: unknown[]) => unknown>)[symbolOf(rl, description)]!.bind(rl)

  it('draws each continuation line after a "| ", and navigates inside it with the arrows before the history', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ history: ['older'] }, 30))
      const setLine = internal(rig.rl, '_setLine')
      const refresh = internal(rig.rl, '_refreshLine')
      setLine('first line\nsecond\nthird one is longer')
      rig.rl.cursor = rig.rl.line.length
      refresh()
      state(rig, log, 'drawn')
      await play(rig, log, [KEY.up, KEY.up, KEY.up, KEY.down, KEY.down, KEY.down, KEY.left, KEY.up, KEY.home, KEY.end, 'X'])
      const flag = Object.getOwnPropertySymbols(rig.rl).find((symbol) => symbol.description === '_isMultiline') as symbol
      log('multiline', (rig.rl as Record<symbol, unknown>)[flag])
    })
  })

  it('adds a new line at the cursor on the terminal, as the REPL does for a continuation', async () => {
    await same(async (rigFor, log) => {
      for (const [text, cursor] of [['abc', 3], ['abc', 1], ['abc\ndef', 5], ['abc\ndef', 2], ['abc\ndef', 7]] as const) {
        const rig = rigFor(terminal({}, 30))
        const setLine = internal(rig.rl, '_setLine')
        setLine(text)
        rig.rl.cursor = cursor
        rig.rl.prevRows = text.slice(0, cursor).split('\n').length - 1
        const save = internal(rig.rl, '_savePreviousState')
        const add = internal(rig.rl, '_addNewLineOnTTY')
        save()
        rig.rl.cursor = cursor
        add()
        state(rig, log, `added at ${cursor} of ${JSON.stringify(text)}`)
        rig.rl.close()
      }
    })
  })

  it('submits a multi-line line whole, and records it in the history', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({}, 30))
      rig.listen('line')
      const setLine = internal(rig.rl, '_setLine')
      setLine('one\ntwo')
      rig.rl.cursor = 7
      await play(rig, log, [KEY.enter, KEY.up])
    })
  })

  it('leaves the history alone in the substring search while a line is multi-line', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ history: ['git status', 'ls'] }, 30))
      const setLine = internal(rig.rl, '_setLine')
      setLine('git\nmore')
      rig.rl.cursor = 3
      await play(rig, log, [KEY.up, KEY.down, KEY.down, KEY.up, KEY.up])
    })
  })
})

describe('the cursor over wide characters', () => {
  const corpus = [
    '', 'plain ascii', '\u4e2d\u6587\u5b57', '\uff21\uff22\uff23', '\u3042\u3044\u3046', '\uac00\ub098\ub2e4',
    'e\u0301', 'a\u0300\u0301\u0302', '\u0e01\u0e34', '\u200b\u200c\u200d', '\ufe0f', 'a\ufe0fb', '\u2764\ufe0f', '\u2764', '\u2615',
    '\u{1f1ef}\u{1f1f5}', '\u{1f1ef}', '\u{1f1ef}\u{1f1f5}\u{1f1fa}', '\u{1f1fa}\u{1f1f8}\u{1f1e9}\u{1f1ea}',
    '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}', '\u{1f600}', '\u{1f600}\u{1f601}', '\u{1f3fb}', '\u{1f44d}\u{1f3fb}',
    '\u{1f468}\u{1f3fd}\u200d\u{1f4bb}', '\u231a', '\u2328\ufe0f', '1\ufe0f\u20e3', '#\ufe0f\u20e3', '\u{e0020}', '\u{e0061}',
    '\u{10ffff}', '\ufffd', '\u{1d11e}', '\u0007', '\x7f', '\u0085', '\u00ad', 'a\tb', 'a\nb', ' ', '\u00a0', '\u3000',
    '\u2014\u2026\u00b7', 'a\u{20000}b', '\u{1f9d1}\u200d\u{1f91d}\u200d\u{1f9d1}'
  ]

  /** A generator the two runs share, so both read the same strings. */
  function random (seed: number): () => number {
    let state = seed >>> 0
    return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 }
  }

  const POOL = [
    [0x20, 0x7e], [0xa0, 0x24f], [0x300, 0x36f], [0x1100, 0x11ff], [0x2000, 0x206f], [0x2190, 0x27bf], [0x2e80, 0x303f], [0x3040, 0x30ff],
    [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xac00, 0xd7a3], [0xfe00, 0xfe0f], [0xff00, 0xffef], [0x1f1e6, 0x1f1ff], [0x1f300, 0x1f64f],
    [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x1f3fb, 0x1f3ff], [0x20000, 0x2a6df], [0x200b, 0x200f], [0xe0020, 0xe007f], [0x0, 0x1f]
  ] as const

  function sample (next: () => number): string {
    const length = 1 + Math.floor(next() * 12)
    let text = ''
    for (let index = 0; index < length; index++) {
      const roll = next()
      if (roll < 0.08) { text += '\u200d'; continue }
      if (roll < 0.14) { text += '\ufe0f'; continue }
      const [low, high] = POOL[Math.floor(next() * POOL.length)] as readonly [number, number]
      text += String.fromCodePoint(low + Math.floor(next() * (high - low + 1)))
    }
    return text
  }

  it('reports the same getCursorPos for each string of the corpus, whatever the width of the output', async () => {
    const transcript = await same(async (rigFor, log) => {
      for (const columns of [80, 10, 3]) {
        const rig = rigFor(terminal({ prompt: '> ' }, columns))
        for (const text of corpus) {
          rig.rl.line = text
          rig.rl.cursor = text.length
          log('pos', columns, text, rig.rl.getCursorPos(), rig.rl._getDisplayPos(`${'> '}${text}`))
        }
      }
    })
    expect(transcript.filter((entry) => (entry as unknown[])[0] === 'pos')).toHaveLength(3 * corpus.length)
  })

  it('reports the same getCursorPos for 2,000 random strings, at the end and in the middle of each', async () => {
    const transcript = await same(async (rigFor, log) => {
      const next = random(20241219)
      const rig = rigFor(terminal({ prompt: '> ' }, 20))
      const narrow = rigFor(terminal({ prompt: '' }, 7))
      for (let count = 0; count < 2000; count++) {
        const text = sample(next)
        const target = count % 2 === 0 ? rig : narrow
        target.rl.line = text
        target.rl.cursor = text.length
        const atEnd = target.rl.getCursorPos()
        target.rl.cursor = Math.floor(next() * (text.length + 1))
        log('pos', count, atEnd, target.rl.getCursorPos())
      }
    })
    expect(transcript.filter((entry) => (entry as unknown[])[0] === 'pos')).toHaveLength(2000)
  })

  it('writes the same redraw sequences when wide characters are typed and deleted', async () => {
    await same(async (rigFor, log) => {
      for (const columns of [10, 7]) {
        const rig = rigFor(terminal({ prompt: '> ' }, columns))
        rig.rl.prompt()
        await play(rig, log, ['\u4e2d\u6587\u5b57\u4e2d\u6587', KEY.left, KEY.left, '\u{1f600}', KEY.home, 'e\u0301', KEY.end, KEY.backspace, KEY.backspace, '\u{1f1ef}\u{1f1f5}', KEY.left, KEY.delete])
        rig.rl.close()
      }
    })
  })

  it('moves over a surrogate pair and a combining mark as Node does: a character at a time for the pair, a code unit for the mark', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal())
      await play(rig, log, ['a\u{1f600}b\u0301c', KEY.left, KEY.left, KEY.left, KEY.left, KEY.right, KEY.right, KEY.ctrl('b'), KEY.backspace, KEY.ctrl('f'), KEY.delete, KEY.ctrl('d')])
    })
  })
})

describe('the interface seen from the outside in terminal mode', () => {
  it('has the same fields after its work in both implementations', async () => {
    await same(async (rigFor, log) => {
      const rig = rigFor(terminal({ history: ['a'] }))
      await play(rig, log, ['x', KEY.up])
      const fields = Object.keys(rig.rl).filter((key) => !key.startsWith('_') && key !== 'historyManager').sort()
      log('fields', fields)
      log('legacy', rig.rl._prompt, rig.rl._sawReturnAt, rig.rl._sawKeyPress, rig.rl._line_buffer, typeof rig.rl._decoder, rig.rl._oldPrompt)
    })
  })

  it.each(implementations)('leaves no listener on the streams once closed (%s)', async (_name, impl) => {
    const { makeRig } = await import('./readline-support.js')
    const rig = makeRig(impl, terminal())
    await settle()
    rig.rl.close()
    expect(rig.input.listenerCount('keypress')).toBe(0)
    expect(rig.input.listenerCount('end')).toBe(0)
    expect(rig.output?.listenerCount('resize')).toBe(0)
  })
})
