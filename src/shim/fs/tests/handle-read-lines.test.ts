// `FileHandle#readLines`, beside Node's: the readline module's own interface class over the handle's read stream
// (`crlfDelay: Infinity`), which gives the lines with `on('line')`, `for await` and `close()` and says so with 'close'. Each case
// runs on the handle Node's `fs/promises.open` gives and on the shim's, over a file with the same content. It has the prompt and
// the events and, as Node's has, no `question`, and it is not an instance of `readline.Interface`.

import { describe, expect, it } from 'vitest'
import { onBothSides, settle, sleep } from './support/both-sides.js'

const BIG = 'x'.repeat(200000)

async function linesOf (content: string | Uint8Array, options?: object): Promise<unknown> {
  const { node, shim } = await onBothSides({ 'f.txt': content }, async (side) => {
    const handle = await side.promises.open(side.path('f.txt'))
    const lines: string[] = []
    for await (const line of handle.readLines(options as never)) lines.push(line)
    return { lines: lines.map((line) => line.length > 50 ? line.length : line), fd: handle.fd }
  })
  expect(shim, JSON.stringify(content.toString().slice(0, 20))).toEqual(node)
  return node
}

describe('FileHandle#readLines', () => {
  it('splits at \\n, \\r\\n and a lone \\r, and gives the last line with or without a newline', async () => {
    expect(await linesOf('a\nb\nc\n')).toEqual({ lines: ['a', 'b', 'c'], fd: -1 })
    expect(await linesOf('a\nb\nc')).toEqual({ lines: ['a', 'b', 'c'], fd: -1 })
    expect(await linesOf('a\r\nb\r\nc\r\n')).toEqual({ lines: ['a', 'b', 'c'], fd: -1 })
    expect(await linesOf('a\rb\rc')).toEqual({ lines: ['a', 'b', 'c'], fd: -1 })
    expect(await linesOf('a\r\nb\nc\rd')).toEqual({ lines: ['a', 'b', 'c', 'd'], fd: -1 })
    expect(await linesOf('\n\na\n\n')).toEqual({ lines: ['', '', 'a', ''], fd: -1 })
    expect(await linesOf('')).toEqual({ lines: [], fd: -1 })
    expect(await linesOf('\n')).toEqual({ lines: [''], fd: -1 })
  })

  it('joins a line cut between chunks, and a \\r\\n cut between two', async () => {
    expect(await linesOf(`${BIG}\ny`)).toEqual({ lines: [200000, 'y'], fd: -1 })
    // Three-byte chunks cut every other two-byte character: 3000 of them are 2000 reads a side, and a thousand cuts.
    expect(await linesOf(`${'é'.repeat(3000)}\nz`, { highWaterMark: 3 })).toEqual({ lines: [3000, 'z'], fd: -1 })
    expect(await linesOf(`${'a'.repeat(7)}\r\n${'b'.repeat(7)}\r\nc`, { highWaterMark: 8 })).toEqual({ lines: ['aaaaaaa', 'bbbbbbb', 'c'], fd: -1 })
  })

  it('reads with the stream\'s options: start, end and encoding', async () => {
    expect(await linesOf('abc\ndef\n', { start: 2 })).toEqual({ lines: ['c', 'def'], fd: -1 })
    expect(await linesOf('abc\ndef\n', { end: 5 })).toEqual({ lines: ['abc', 'de'], fd: -1 })
    expect(await linesOf(Buffer.from([0xe9, 10, 0x61]), { encoding: 'latin1' })).toEqual({ lines: ['é', 'a'], fd: -1 })
  })

  it('is an emitter of line, pause and close, in that order, and closes the handle when the file ends', async () => {
    const { node, shim } = await onBothSides({ 'f.txt': 'a\nb\n' }, async (side) => {
      const handle = await side.promises.open(side.path('f.txt'))
      const readline = side.name === 'node' ? await import('node:readline') : await import('../../polyfills/readline.js')
      const rl = handle.readLines()
      const fields = [rl.terminal, rl.closed, rl.line, rl.crlfDelay, rl.input?.constructor?.name, typeof rl.close, typeof rl.pause, typeof rl.resume, typeof rl.on, typeof rl.question, typeof rl.prompt, typeof rl.setPrompt, rl.getPrompt(), rl instanceof readline.Interface]
      const events: string[] = []
      for (const name of ['line', 'close', 'pause', 'resume', 'error']) rl.on(name, (...args: unknown[]) => { events.push(args.length > 0 ? `${name}:${String(args[0])}` : name) })
      await sleep(60)
      return { fields, events, closed: rl.closed, fd: handle.fd }
    })
    expect(shim).toEqual(node)
    expect((node as { events: string[] }).events).toEqual(['line:a', 'line:b', 'pause', 'close'])
    expect((node as { fields: unknown[] }).fields.slice(-5)).toEqual(['undefined', 'function', 'function', '> ', false])
  })

  it('closes on close(), once, without closing the file, and a closed one refuses pause and resume', async () => {
    const { node, shim } = await onBothSides({ 'f.txt': 'a\nb\nc\n' }, async (side) => {
      const handle = await side.promises.open(side.path('f.txt'))
      const rl = handle.readLines()
      const got: string[] = []
      const closes: string[] = []
      rl.on('line', (line: string) => { got.push(line); if (line === 'a') rl.close() })
      rl.on('close', () => { closes.push('close') })
      await sleep(60)
      rl.close()
      const refused = [await settle(() => rl.pause()), await settle(() => rl.resume())]
      const state = [handle.fd >= 0, rl.input.destroyed, rl.closed]
      await handle.close().catch(() => undefined)
      return { got, closes, state, refused }
    })
    expect(shim).toEqual(node)
  })

  it('iterates the lines from the first call, ends at close, and gives the same finished iterator twice', async () => {
    const { node, shim } = await onBothSides({ 'f.txt': 'a\nb\nc\n' }, async (side) => {
      const handle = await side.promises.open(side.path('f.txt'))
      const rl = handle.readLines()
      const iterator = rl[Symbol.asyncIterator]()
      await sleep(40)
      const lines = [await iterator.next(), await iterator.next(), await iterator.next(), await iterator.next()]
      const second = rl[Symbol.asyncIterator]() === iterator
      const again: unknown[] = []
      for await (const line of rl) again.push(line)
      const other = await side.promises.open(side.path('f.txt'))
      const early = other.readLines()
      const first = await early[Symbol.asyncIterator]().next()
      const returned = await early[Symbol.asyncIterator]().return?.()
      await sleep(40)
      return { lines, second, again, first, returned, closed: early.closed, fd: other.fd }
    })
    expect(shim).toEqual(node)
  })

  it('does not hear lines emitted before a listener came, and refuses a handle that is closed', async () => {
    const { node, shim } = await onBothSides({ 'f.txt': 'a\nb\n' }, async (side) => {
      const handle = await side.promises.open(side.path('f.txt'))
      const rl = handle.readLines()
      await sleep(40)
      const late: string[] = []
      rl.on('line', (line: string) => { late.push(line) })
      await sleep(40)
      const closed = await side.promises.open(side.path('f.txt'))
      await closed.close()
      return { late, closed: await settle(() => closed.readLines()) }
    })
    expect(shim).toEqual(node)
    expect((node as { late: string[] }).late).toEqual([])
  })
})
