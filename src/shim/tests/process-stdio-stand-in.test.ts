// process.stdout, stderr and stdin before the page's `stream` module has loaded, which a page that never loads it never
// leaves: small objects that answer write, end, cork, destroy, the event-emitter methods and an input at its end as Node's
// stdio does, and that become Node's own kind of stream, in place, when `stream` registers. This file must not import
// `stream`, whose loading is what ends the stand-in (process-stdio.test.ts holds the streams).

import { describe, expect, it, vi } from 'vitest'
import { inNode, inPage, pageProcess } from './support/process-beside-node.js'

const CASES: Record<string, string> = {
  'the same object at each read': 'log(process.stdout === process.stdout, process.stdin === process.stdin, process.stdout === process.stderr)',
  'fd, isTTY and the markers of Node\'s stdio': 'log(process.stdout.fd, process.stderr.fd, process.stdin.fd, process.stdout.isTTY, process.stderr.isTTY, process.stdin.isTTY, process.stdout._isStdio, process.stdout._type, process.stdout.readable, process.stdout.autoClose)',
  'the name of its constructor': 'log(process.stdout.constructor.name, process.stdin.constructor.name)',
  'a write returns true and reaches the output': "log(process.stdout.write('hello\\n'))",
  'two writes': "process.stdout.write('one\\n'); process.stdout.write('two\\n')",
  'a write of a Buffer': "process.stdout.write(Buffer.from('bytes\\n'))",
  'a write of bytes': 'process.stdout.write(new Uint8Array([104, 105, 10]))',
  'a write with an encoding': "process.stdout.write('caf\\u00e9\\n', 'utf8')",
  'a write with a callback, called after the call returns': "process.stdout.write('cb\\n', () => log('callback')); log('after write')",
  'a write with an encoding and a callback': "process.stdout.write('cb\\n', 'utf8', () => log('callback'))",
  'end finishes, and says so': "process.stdout.on('finish', () => log('finish')); process.stdout.end('bye\\n'); log('after end')",
  'end with nothing': "process.stdout.on('finish', () => log('finish')); process.stdout.end(); log('after end')",
  'end hands its callback on': "process.stdout.end('bye\\n', () => log('end callback'))",
  'cork and uncork are accepted': "process.stdout.cork(); process.stdout.write('a\\n'); process.stdout.uncork()",
  'destroy leaves the stream usable': "process.stdout.on('close', () => log('close')); process.stdout.destroy(); setTimeout(() => process.stdout.write('still\\n'), 5)",
  'a listener is added and removed': "const f = () => {}; process.stdout.on('drain', f); log(process.stdout.listenerCount('drain')); process.stdout.off('drain', f); log(process.stdout.listenerCount('drain'))",
  'a listener that runs once': "process.stdout.once('foo', () => log('foo once')); log(process.stdout.emit('foo'), process.stdout.emit('foo'))",
  'on returns the stream': 'log(process.stdout.on("x", () => {}) === process.stdout, process.stdout.once("x", () => {}) === process.stdout, process.stdout.removeAllListeners() === process.stdout)',
  'eventNames and listeners': "const f = () => {}; process.stdout.on('a', f); process.stdout.on('b', f); log(process.stdout.eventNames(), process.stdout.listeners('a').length)",
  'emit of an error with no listener throws it': "process.stdout.emit('error', new Error('boom'))",
  'stdin ends at once, and says so': "process.stdin.on('end', () => log('end')); process.stdin.on('data', (d) => log('data', String(d)))",
  'stdin.resume ends it too': "process.stdin.on('end', () => log('end')); log(process.stdin.resume() === process.stdin)",
  'stdin.read is null': 'log(process.stdin.read())',
  'stdin as an async iterable': "(async () => { let n = 0; for await (const chunk of process.stdin) n += chunk.length; log('iterated', n) })()",
  'stdin.setEncoding and pause return the stream': "log(process.stdin.setEncoding('utf8') === process.stdin, process.stdin.pause() === process.stdin)",
  'openStdin returns stdin and starts it': "process.stdin.on('end', () => log('end')); log(process.openStdin() === process.stdin)",
  'openStdin prints no warning': 'process.openStdin()'
}

describe('process.stdout, stderr and stdin before `stream` loads, beside Node 24', () => {
  it.each(Object.entries(CASES))('%s', async (name, body) => {
    // Node's stdin over the null device ends on its own time, which a slow runner can take past 20 ms: both sides wait longer for a case that reads it.
    const settleMs = /^(stdin|openStdin)/.test(name) ? 250 : undefined
    const node = inNode(body, [], settleMs)
    const page = await inPage(body, {}, settleMs)
    expect(page).toEqual(node)
  })
})

describe('the stand-in stdio of the page', () => {
  it('prints each write as one console line, stdout through console.log and stderr through console.error', async () => {
    const { process } = pageProcess(false)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.stdout.write('out\n')
      process.stderr.write('err\n')
      process.stdout.write('no newline')
      const bytes = new TextEncoder().encode('é\n')
      process.stdout.write(bytes.slice(0, 1))
      process.stdout.write(bytes.slice(1))
      expect(log.mock.calls).toEqual([['out'], ['no newline'], ['é']])
      expect(error.mock.calls).toEqual([['err']])
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  })

  it('keeps a stream a program assigned, as a plain property would', () => {
    const { process } = pageProcess()
    const mine = { write: vi.fn() }
    ;(process as unknown as { stdout: unknown }).stdout = mine
    expect(process.stdout).toBe(mine)
  })

  it('answers a replaced write, which is how a program captures its own output', () => {
    const { process } = pageProcess()
    const seen: string[] = []
    process.stdout.write = ((chunk: unknown): boolean => { seen.push(String(chunk)); return true }) as typeof process.stdout.write
    process.stdout.write('captured\n')
    expect(seen).toEqual(['captured\n'])
  })

  it('becomes the stream of the page\'s `stream` module, in place, when the module loads, and keeps what a program had set on it', async () => {
    const { process, target } = pageProcess(false)
    const held = process.stdout
    const err = process.stderr
    const input = process.stdin
    const heard: string[] = []
    held.on('finish', () => { heard.push('finish') })
    held.once('drain', () => { heard.push('drain') })
    const mine = vi.fn(() => true)
    ;(held as unknown as { marker: string }).marker = 'mine'
    // A page's target is its global object, where the module finds the hook that upgrades a stand-in at once; this test's is not.
    const hook = Symbol.for('orivon.process.stream.upgrade')
    ;(globalThis as unknown as Record<symbol, unknown>)[hook] = (target as unknown as Record<symbol, unknown>)[hook]
    const stream = await import('../polyfills/stream.js')
    delete (globalThis as unknown as Record<symbol, unknown>)[hook]
    expect(held instanceof stream.Writable).toBe(true)
    expect(target.process?.stdout).toBe(held)
    expect(held instanceof stream.Writable).toBe(true)
    expect(err instanceof stream.Writable).toBe(true)
    expect(input instanceof stream.Readable).toBe(true)
    expect((held as unknown as { marker: string }).marker).toBe('mine')
    expect(held.listenerCount('finish')).toBe(1)
    expect(held.listenerCount('drain')).toBe(1)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      held.write = mine as unknown as typeof held.write
      held.write('replaced\n')
      expect(mine).toHaveBeenCalledOnce()
      delete (held as unknown as { write?: unknown }).write
      held.end('last\n')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(log.mock.calls).toEqual([['last']])
      expect(heard).toContain('finish')
    } finally {
      log.mockRestore()
    }
  })

  it('leaves an input that ended before the module loaded ended, and hands on the listeners of one that had not', async () => {
    const early = pageProcess(false)
    const late = pageProcess(false)
    const ended: string[] = []
    early.process.stdin.on('end', () => { ended.push('early end') })
    early.process.stdin.resume()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ended).toEqual(['early end'])
    late.process.stdin.on('end', () => { ended.push('late end') })
    late.process.stdin.resume()
    await import('../polyfills/stream.js')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ended).toEqual(['early end', 'late end'])
    const afterEnd = vi.fn()
    early.process.stdin.on('end', afterEnd)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(afterEnd).not.toHaveBeenCalled()
  })
})
