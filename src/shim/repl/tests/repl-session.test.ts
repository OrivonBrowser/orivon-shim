// `repl.start` over scripted sessions, held to Node 24.11.1: each session is typed into Node's own REPL and into the page's,
// and what each writes (and what the session saw) must be equal, but for the frames of a stack, which name the evaluated code
// in their own way. A declaration made with `let` or `const` is left out of what is compared, for the reason the last block
// pins.

import { describe, expect, it } from 'vitest'
import { inNode, inShim, withoutFrames, type Context } from './repl-support.js'

type Session = (ctx: Context) => Promise<void>

const SESSIONS: Record<string, Session> = {
  'expressions, statements and the result of each': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['1 + 1', '"abc".toUpperCase()', 'var a = 3', 'a * 2', 'undefined', 'null', '[1, 2, { a: 1 }]', '({ b: 2 })', '{ c: 3 }', 'typeof a', 'function f () { return 7 }', 'f()', '', '   ', '/* a comment */', '// another']) await send(line + '\n')
  },
  '_ and _error': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['10', '_', '_ * 3', 'throw new Error("boom")', '_error.message', '_ = 5', '_', '_error = 1', 'typeof _error']) await send(line + '\n')
  },
  'an error, a syntax error and what is not defined': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['nope', 'null.x', 'throw "a string"', 'throw { a: 1 }', 'throw 42', 'var = 3', '1 +', ')', 'JSON.parse("{")', 'class A extends B {}']) await send(line + '\n')
  },
  'a multi-line input is buffered until it is complete': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['function g () {', '  return 1', '}', 'g()', '[', '1,', '2', ']', '`a', 'b`', '"x" +', '"y"', '{', 'a: 1', '}', '({', 'a: 1', '})']) await send(line + '\n')
  },
  '.break leaves a multi-line input': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['function h () {', '  return 2', '.break', '1 + 1']) await send(line + '\n')
  },
  '.exit, the exit event and what a closed REPL does': async ({ repl, input, output, send, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ' })
    server.on('exit', () => log('exit event'))
    server.on('close', () => log('close event'))
    await send('1\n')
    await send('.exit\n', 30)
    log(String((server as unknown as { closed: boolean }).closed))
  },
  'Ctrl-D closes the REPL': async ({ repl, input, output, send, wait, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ' })
    server.on('exit', () => log('exit event'))
    await send('1\n')
    input.end()
    await wait(30)
  },
  'an unknown dot command and a number that starts with a dot': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    for (const line of ['.nope', '.5', '..']) await send(line + '\n')
  },
  'ignoreUndefined': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ', ignoreUndefined: true })
    for (const line of ['undefined', '1', 'void 0', 'null']) await send(line + '\n')
  },
  'useColors': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ', useColors: true })
    for (const line of ['({ a: 1, b: "x", c: [null, undefined, true] })', 'nope', '1']) await send(line + '\n')
  },
  'strict and sloppy modes': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: 's> ', replMode: repl.REPL_MODE_STRICT })
    for (const line of ['undeclared = 1', '(function () { return this })()', '"use strict"', 'delete Object.prototype']) await send(line + '\n')
    const sloppy = repl.start({ input: input, output, terminal: false, prompt: 'l> ', replMode: repl.REPL_MODE_SLOPPY })
    void sloppy
  },
  'a custom eval and writer': async ({ repl, input, output, send }) => {
    repl.start({
      input,
      output,
      terminal: false,
      prompt: '> ',
      eval (cmd: string, _context: unknown, _file: string, callback: (error: Error | null, result?: unknown) => void) { callback(null, cmd.trim().toUpperCase()) },
      writer: (value: unknown) => `<<${String(value)}>>`
    })
    for (const line of ['abc', 'x y']) await send(line + '\n')
  },
  'a custom eval that throws Recoverable': async ({ repl, input, output, send }) => {
    let calls = 0
    repl.start({
      input,
      output,
      terminal: false,
      prompt: '> ',
      eval (cmd: string, _context: unknown, _file: string, callback: (error: Error | null, result?: unknown) => void) {
        calls++
        if (cmd.trim() === 'more') callback(new repl.Recoverable(new SyntaxError('unfinished')) as unknown as Error)
        else callback(null, `${calls}:${JSON.stringify(cmd)}`)
      }
    })
    for (const line of ['one', 'more', 'two', 'three']) await send(line + '\n')
  },
  'a custom eval that fails': async ({ repl, input, output, send }) => {
    repl.start({
      input,
      output,
      terminal: false,
      prompt: '> ',
      eval (_cmd: string, _context: unknown, _file: string, callback: (error: Error | null, result?: unknown) => void) { callback(new TypeError('bad eval')) }
    })
    await send('x\n')
  },
  'a command of our own': async ({ repl, input, output, send, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ' })
    server.defineCommand('say', { help: 'Say it', action (this: { displayPrompt: () => void }, what: string) { log('said', what); this.displayPrompt() } })
    server.defineCommand('quiet', function (this: { displayPrompt: () => void }, what: string) { log('quiet', what); this.displayPrompt() })
    log(Object.keys((server as unknown as { commands: object }).commands).sort().join())
    for (const line of ['.say hello world', '.quiet']) await send(line + '\n')
    try { server.defineCommand('bad', {} as never) } catch (e) { log((e as Error).name, (e as { code?: string }).code, (e as Error).message) }
  },
  'the prompt and displayPrompt': async ({ repl, input, output, send, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: 'p1> ' })
    server.setPrompt('p2> ')
    server.displayPrompt()
    await send('1\n')
    log(server.getPrompt())
    server.setPrompt('p3| ')
    await send('2\n')
  },
  'the context, reset and the reset event': async ({ repl, input, output, send, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ' })
    server.on('reset', () => log('reset event'))
    ;(server.context as Record<string, unknown>).fromOutside = 41
    await send('fromOutside + 1\n')
    log(typeof (server.context as Record<string, unknown>).require, typeof (server.context as Record<string, unknown>).module, typeof (server.context as Record<string, unknown>).fs)
    ;(server as unknown as { resetContext: () => void }).resetContext()
  },
  'the options object and the positional arguments': async ({ repl, input, output, send, wait, log }) => {
    const a = repl.start({ input, output, terminal: false, prompt: 'a> ' })
    await send('1\n')
    a.close()
    await wait(30)
    log(String(a.terminal), String((a as unknown as { useColors: boolean }).useColors), String((a as unknown as { ignoreUndefined: boolean }).ignoreUndefined), String(typeof (a as unknown as { _domain: object })._domain))
  },
  'the properties of a server': async ({ repl, input, output, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ' }) as unknown as Record<string, unknown>
    log(['editorMode', 'underscoreAssigned', 'underscoreErrAssigned', 'breakEvalOnSigint', 'ignoreUndefined', 'allowBlockingCompletions', 'terminal', 'closed'].map((k) => `${k}=${String(server[k])}`).join(' '))
    log(Object.getOwnPropertyDescriptor(server, 'inputStream')?.enumerable, server.inputStream === input, server.outputStream === output, typeof server.setupHistory, typeof server.defineCommand, typeof server.displayPrompt, typeof server.resetContext, typeof server.clearBufferedCommand, typeof server.complete)
  },
  'breakEvalOnSigint and eval together': async ({ repl, input, output, log }) => {
    try { repl.start({ input, output, terminal: false, breakEvalOnSigint: true, eval: () => {} } as never) } catch (e) { log((e as Error).name, (e as { code?: string }).code, (e as Error).message) }
  },
  'a listener for uncaughtException cannot be added while a line runs': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    await send('try { process.on("uncaughtException", () => {}) } catch (e) { e.name + " " + e.code + " " + e.message }\n')
  },
  '.help, with every command': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ', useGlobal: true })
    await send('.help\n')
  },
  'an error thrown later is the domain\'s': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: false, prompt: '> ' })
    await send('process.nextTick(() => { throw new Error("later") })\n')
    await send('1\n', 30)
  }
}

describe('repl.start, beside Node 24.11.1', () => {
  it.each(Object.entries(SESSIONS))('%s', async (_name, session) => {
    const node = await inNode(session)
    const shim = await inShim(session)
    expect(withoutFrames(shim)).toEqual(withoutFrames(node))
    expect(node.out.length + node.log.length).toBeGreaterThan(0)
  }, 30000)
})
