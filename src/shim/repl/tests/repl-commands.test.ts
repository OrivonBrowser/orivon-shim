// The dot commands, the editor mode, files and history, and tab completion, held to Node 24.11.1.

import { describe, expect, it } from 'vitest'
import { inNode, inShim, withoutFrames, type Context } from './repl-support.js'

type Session = (ctx: Context) => Promise<void>

const SESSIONS: Record<string, Session> = {
  '.save writes the lines of the session, and says where': async ({ repl, input, output, send, file, read, log }) => {
    repl.start({ input, output, terminal: false, prompt: '> ', useGlobal: true })
    for (const line of ['var q = 1', 'q + 1', '.save']) await send(line + '\n')
    await send(`.save ${file('session.js')}\n`, 40)
    log(JSON.stringify(await read('session.js')))
  },
  '.load runs a file line by line': async ({ repl, input, output, send, write, file }) => {
    repl.start({ input, output, terminal: false, prompt: '> ', useGlobal: true })
    await write('in.js', 'var loaded = 5\nloaded * 2\n')
    for (const line of [`.load ${file('in.js')}`, `.load ${file('missing.js')}`, '.load', 'loaded']) await send(line + '\n', 30)
  },
  '.editor with Ctrl-D and with Ctrl-C': async ({ repl, input, output, send, log }) => {
    const server = repl.start({ input, output, terminal: true, prompt: '> ', useGlobal: true }) as unknown as { editorMode: boolean }
    await send('.editor\n')
    log(String(server.editorMode))
    await send('var ed = 1\n')
    await send('ed + 1\n')
    await send('\x04')
    log(String(server.editorMode))
    await send('.editor\n')
    await send('1 + 1\n')
    await send('\x03')
    log(String(server.editorMode))
  },
  'a terminal REPL answers and keeps its prompt': async ({ repl, input, output, send }) => {
    repl.start({ input, output, terminal: true, prompt: '> ', useGlobal: true })
    for (const line of ['1 + 2', 'var t = [1, 2, 3]', 't.length']) await send(line + '\r')
  },
  'tab completion of a command, a global and a property': async ({ repl, input, output, send, log }) => {
    const server = repl.start({ input, output, terminal: false, prompt: '> ', useGlobal: true }) as unknown as { complete: (line: string, cb: (e: unknown, r: [string[], string]) => void) => void, context: Record<string, unknown> }
    server.context.obj = { alpha: 1, alphabet: 2, beta: 3 }
    for (const line of ['.he', '.', 'obj.al', 'obj.', 'obj.be', 'obj.nothing.', 'Math.ma', 'Strin', 'require("fs', 'obj?.a']) {
      await new Promise<void>((resolve) => { server.complete(line, (e, r) => { log(JSON.stringify(line), e === null ? JSON.stringify(r) : 'error'); resolve() }) })
    }
  },
  'the history file': async ({ repl, input, output, send, wait, file, read, log }) => {
    const server = repl.start({ input, output, terminal: true, prompt: '> ', useGlobal: true }) as unknown as { setupHistory: (file: string, cb: (e: unknown) => void) => void, history: string[] }
    await new Promise<void>((resolve) => { server.setupHistory(file('history.txt'), (e) => { log('history ready', e === null || e === undefined ? 'ok' : 'error'); resolve() }) })
    for (const line of ['1 + 1', '2 + 2']) await send(line + '\r', 30)
    await wait(100)
    log(JSON.stringify(server.history), JSON.stringify(await read('history.txt')))
  }
}

describe('commands, editor, files, history and completion, beside Node 24.11.1', () => {
  it.each(Object.entries(SESSIONS))('%s', async (_name, session) => {
    const node = await inNode(session)
    const shim = await inShim(session)
    expect(withoutFrames(shim)).toEqual(withoutFrames(node))
    expect(node.out.length + node.log.length).toBeGreaterThan(0)
  }, 30000)
})
