// process.stdout, process.stderr and process.stdin once the page's `stream` module is loaded: Node's own kind of stream,
// held against Node 24 whose stdout is a file (its SyncWriteStream) and whose stdin is /dev/null. A case runs the same
// body in the page's process and in a Node beside it; what the body logged, what it threw and what reached stdout must be
// equal. A page's chunk is a console line, so these cases write whole lines. The stand-in a page has before `stream`
// loads is process-stdio-stand-in.test.ts.

import { describe, expect, it, vi } from 'vitest'
import * as stream from '../polyfills/stream.js'
import { inNode, inPage, pageProcess } from './support/process-beside-node.js'

const modules = { stream }

const CASES: Record<string, string> = {
  'the same stream at each read': 'log(process.stdout === process.stdout, process.stderr === process.stderr, process.stdin === process.stdin, process.stdout === process.stderr)',
  'what stdout is': "const s = process.stdout; log(s.fd, s.isTTY, s.writable, s.readable, s._isStdio, s._type, s.autoClose, s.writableHighWaterMark, s.destroyed, s.writableLength, s._writableState.decodeStrings, s._writableState.defaultEncoding, s._writableState.objectMode, s.columns, s.rows, typeof s.destroySoon, s._destroy.name, s.eventNames(), s.listenerCount('error'))",
  'what stderr is': "const s = process.stderr; log(s.fd, s.isTTY, s.writable, s.readable, s._isStdio, s._type, s.autoClose, s.writableHighWaterMark, s.destroyed, s.writableLength, s.eventNames())",
  'an instance of Writable, and not of Readable': 'log(process.stdout instanceof stream.Writable, process.stdout instanceof stream.Readable, process.stderr instanceof stream.Writable, process.stdin instanceof stream.Readable, process.stdin instanceof stream.Writable)',
  'the class names of the chain': "const names = (o) => { const out = []; for (let p = Object.getPrototypeOf(o); p; p = Object.getPrototypeOf(p)) out.push(p.constructor.name); return out.slice(0, 2) }; log(names(process.stdout), names(process.stdin))",
  'a write returns true and reaches the output': "log(process.stdout.write('hello\\n'))",
  'a write of two chunks': "process.stdout.write('one\\n'); process.stdout.write('two\\n')",
  'a write of a Buffer': "process.stdout.write(Buffer.from('bytes\\n'))",
  'a write of a Uint8Array': 'process.stdout.write(new Uint8Array([104, 105, 10]))',
  'a write with an encoding': "process.stdout.write('caf\\u00e9\\n', 'utf8')",
  'a write of text with characters beyond the first plane': "process.stdout.write('\\ud83d\\ude00 smile\\n')",
  'a write with a callback, called after the call returns': "process.stdout.write('cb\\n', () => log('callback')); log('after write')",
  'a write with an encoding and a callback': "process.stdout.write('cb\\n', 'utf8', () => log('callback'))",
  'what the callback of a write is called with': "process.stdout.write('cb\\n', (...args) => log('callback', args)); process.stdout.write('cb\\n', 'utf8', (...args) => log('callback with an encoding', args)); process.stdout.write('', (...args) => log('callback for an empty chunk', args))",
  'what the callback of a write on stderr is called with': "process.stderr.write('cb\\n', (...args) => log('callback', args)); process.stderr.write('cb\\n', 'utf8', (...args) => log('callback with an encoding', args))",
  'what the callback of end is called with': "process.stdout.end('bye\\n', (...args) => log('end callback', args))",
  'what the callbacks of corked writes are called with': "process.stdout.cork(); process.stdout.write('a\\n', (...args) => log('first', args)); process.stdout.write('b\\n', (...args) => log('second', args)); process.stdout.uncork()",
  'a write of an empty string': "log(process.stdout.write('')); process.stdout.write('\\n')",
  'writableLength after writes': "process.stdout.write('a\\n'); process.stdout.write('b\\n'); log(process.stdout.writableLength)",
  'cork holds the writes and uncork lets them out': "process.stdout.cork(); process.stdout.write('a\\n'); process.stdout.write('b\\n'); log('corked', process.stdout._writableState.corked, process.stdout.writableLength); process.stdout.uncork(); log('uncorked', process.stdout._writableState.corked, process.stdout.writableLength)",
  'end writes its chunk and finishes, and the stream stays': "process.stdout.on('finish', () => log('finish')); process.stdout.on('close', () => log('close')); process.stdout.end('bye\\n'); log(process.stdout._writableState.ending)",
  'the callback of end': "process.stdout.end('bye\\n', () => log('end callback'))",
  'end with nothing': "const seen = []; process.stdout.on('finish', () => seen.push('finish')); process.stdout.end(); setTimeout(() => log(seen.sort(), process.stdout.destroyed, process.stdout._writableState.ending), 5)",
  'a write after end is an error, to the listener and to the callback': "const seen = []; process.stdout.on('error', (e) => seen.push(['error', e.code, e.message].join(' '))); process.stdout.end('last\\n'); process.stdout.write('after\\n', (e) => seen.push(['callback', e && e.code].join(' '))); setTimeout(() => log(seen.sort()), 5)",
  'destroy closes and leaves the stream usable': "process.stdout.on('close', () => log('close')); process.stdout.destroy(); log(process.stdout.destroyed); setTimeout(() => { log(process.stdout.destroyed); process.stdout.write('still\\n') }, 5)",
  'destroy with an error': "process.stdout.on('error', (e) => log('error', e.message)); process.stdout.on('close', () => log('close')); process.stdout.destroy(new Error('boom'))",
  'setDefaultEncoding': "log(process.stdout.setDefaultEncoding('utf8') === process.stdout)",
  'a listener is added and removed': "const f = () => {}; process.stdout.on('drain', f); log(process.stdout.listenerCount('drain')); process.stdout.off('drain', f); log(process.stdout.listenerCount('drain'))",
  'a listener that runs once': "process.stdout.once('finish', () => log('finish once')); process.stdout.end(); process.stdout.emit('finish')",
  'pipe from a Readable whose end leaves stdout open': "const r = stream.Readable.from(['x\\n', 'y\\n']); r.pipe(process.stdout); r.on('end', () => log('source end')); r.on('close', () => log('source close'))",
  'pipeline into stdout': "stream.pipeline(stream.Readable.from(['p\\n', 'q\\n']), process.stdout, (e) => log('pipeline done', e && e.code))",
  'a Transform that writes to stdout': "const t = new stream.Transform({ transform (chunk, enc, cb) { cb(null, String(chunk).toUpperCase()) } }); t.pipe(process.stdout); t.write('up\\n'); t.end()",
  'write on stderr is a stderr write': "process.stderr.write('to stderr\\n')",
  'stdin has fd 0': 'log(process.stdin.fd, process.stdin.isTTY, process.stdin.readable)',
  'stdin ends at once, and says so': "process.stdin.on('end', () => log('end')); process.stdin.on('data', (d) => log('data', String(d))); process.stdin.on('close', () => log('close'))",
  'stdin.resume ends it too': "process.stdin.on('end', () => log('end')); log(process.stdin.resume() === process.stdin)",
  'stdin.read is null': "log(process.stdin.read())",
  'stdin readable listener': "process.stdin.on('readable', () => { const chunk = process.stdin.read(); log('readable', chunk) }); process.stdin.on('end', () => log('end'))",
  'stdin as an async iterable': "(async () => { let n = 0; for await (const chunk of process.stdin) n += chunk.length; log('iterated', n) })()",
  'stdin.setEncoding': "log(process.stdin.setEncoding('utf8') === process.stdin)",
  'stdin.pause and isPaused': "process.stdin.pause(); log(process.stdin.isPaused())",
  'stdin.pipe into a Writable': "const out = []; const w = new stream.Writable({ write (c, e, cb) { out.push(String(c)); cb() } }); w.on('finish', () => log('finish', out.length)); process.stdin.pipe(w)",
  'stdin.destroy': "process.stdin.on('close', () => log('close')); process.stdin.destroy(); log(process.stdin.destroyed)",
  'openStdin returns stdin and starts it': "process.stdin.on('end', () => log('end')); log(process.openStdin() === process.stdin)",
  'openStdin prints no warning': "process.openStdin()"
}

describe('process.stdout, stderr and stdin as streams, beside Node 24', () => {
  it.each(Object.entries(CASES))('%s', async (name, body) => {
    // Node's stdin over the null device ends on its own time, which a Windows runner can take past 20 ms: both sides wait longer for a case that reads it.
    const settleMs = /^(stdin|openStdin)/.test(name) ? 250 : undefined
    const node = inNode(body, ['stream'], settleMs)
    const page = await inPage(body, modules, settleMs)
    expect(page).toEqual(node)
  })
})

describe('the stdio streams of the page', () => {
  it('print each newline-terminated chunk as one console line, stdout through console.log and stderr through console.error', async () => {
    const { process } = pageProcess(false)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.stdout.write('out\n')
      process.stderr.write('err\n')
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(log.mock.calls).toEqual([['out']])
      expect(error.mock.calls).toEqual([['err']])
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  })

  it('call the callback of a write with null, as Node does, on stdout and on stderr, with and without an encoding', async () => {
    const { process } = pageProcess(false)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const calls: unknown[][] = []
      for (const [name, out] of [['stdout', process.stdout], ['stderr', process.stderr]] as const) {
        out.write('a\n', (...args: unknown[]) => calls.push([name, 'plain', ...args]))
        out.write('b\n', 'utf8', (...args: unknown[]) => calls.push([name, 'encoded', ...args]))
        out.write(new Uint16Array([0x0a0a]), (...args: unknown[]) => calls.push([name, 'a view', ...args]))
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(calls.sort()).toEqual([
        ['stderr', 'a view', null], ['stderr', 'encoded', null], ['stderr', 'plain', null],
        ['stdout', 'a view', null], ['stdout', 'encoded', null], ['stdout', 'plain', null]
      ])
    } finally {
      log.mockRestore()
      error.mockRestore()
    }
  })

  it('refuse a chunk that is no text and no bytes as Node does, on stdout and on stderr', () => {
    const { process } = pageProcess(false)
    for (const out of [process.stdout, process.stderr]) {
      let thrown: unknown
      try { out.write(5 as never) } catch (error) { thrown = error }
      expect(thrown).toBeInstanceOf(TypeError)
      expect((thrown as { code: string }).code).toBe('ERR_INVALID_ARG_TYPE')
      expect((thrown as Error).message).toBe('The "chunk" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (5)')
    }
  })

  // readable-stream compares the destination with the `process.stdout` of its own realm, which in a page is the page's.
  it('are left open by a pipe into them, as Node leaves them: a Readable that ends does not end stdout', async () => {
    const { process } = pageProcess()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const host = vi.spyOn(globalThis.process, 'stdout', 'get').mockReturnValue(process.stdout as unknown as typeof globalThis.process.stdout)
    try {
      const finished = vi.fn()
      process.stdout.on('finish', finished)
      stream.Readable.from(['x\n', 'y\n']).pipe(process.stdout as unknown as NodeJS.WritableStream)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(log.mock.calls).toEqual([['x'], ['y']])
      expect(finished).not.toHaveBeenCalled()
    } finally {
      host.mockRestore()
      log.mockRestore()
    }
  })

  it('print a chunk with no newline at its end as a line of its own, and bytes split inside a character whole', async () => {
    const { process } = pageProcess()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      process.stdout.write('no newline')
      const bytes = new TextEncoder().encode('é\n')
      process.stdout.write(bytes.slice(0, 1))
      process.stdout.write(bytes.slice(1))
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(log.mock.calls).toEqual([['no newline'], ['é']])
    } finally {
      log.mockRestore()
    }
  })

  it('are streams of the page\'s own `stream` module, and the one a program held before it loaded is the same object', () => {
    const { process, target } = pageProcess()
    expect(process.stdout instanceof stream.Writable).toBe(true)
    expect(process.stderr instanceof stream.Writable).toBe(true)
    expect(process.stdin instanceof stream.Readable).toBe(true)
    expect(target.process?.stdout).toBe(process.stdout)
  })

  it('keep a stream a program assigned, as a plain property would', () => {
    const { process } = pageProcess()
    const mine = new stream.PassThrough()
    ;(process as unknown as { stdout: unknown }).stdout = mine
    expect(process.stdout).toBe(mine)
  })

  it('hear a replaced write, which is how a program captures its own output', () => {
    const { process } = pageProcess()
    const seen: string[] = []
    process.stdout.write = ((chunk: unknown): boolean => { seen.push(String(chunk)); return true }) as typeof process.stdout.write
    process.stdout.write('captured\n')
    expect(seen).toEqual(['captured\n'])
  })
})
