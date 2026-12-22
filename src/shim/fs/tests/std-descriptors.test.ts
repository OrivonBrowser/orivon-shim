// Descriptors 0, 1 and 2 are process.stdin, process.stdout and process.stderr in both families.

import { PassThrough } from 'stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

const stdin = Object.getOwnPropertyDescriptor(process, 'stdin') as PropertyDescriptor

afterEach(async () => {
  vi.restoreAllMocks()
  Object.defineProperty(process, 'stdin', stdin)
  await unloadShim()
})

/** What the named stream was given, in order; nothing reaches the terminal. */
function capture (name: 'stdout' | 'stderr'): string[] {
  const written: string[] = []
  vi.spyOn(process[name], 'write').mockImplementation((chunk: unknown) => { written.push(String(chunk)); return true })
  return written
}

const input = (): PassThrough => {
  const stream = new PassThrough()
  Object.defineProperty(process, 'stdin', { value: stream, configurable: true })
  return stream
}

describe('descriptors 1 and 2', () => {
  it('write to process.stdout and process.stderr in both families, and answer the bytes written', async () => {
    const { fs } = await loadShim('worker')
    const out = capture('stdout')
    const err = capture('stderr')
    expect(fs.writeSync(1, 'sync ')).toBe(5)
    expect(fs.writeSync(2, Buffer.from('two'), 0, 3, null)).toBe(3)
    fs.writeFileSync(1, 'whole ')
    fs.appendFileSync(2, 'more')
    await new Promise<void>((resolve, reject) => { fs.write(1, 'async', (error, count) => { if (error !== null) reject(error); else { expect(count).toBe(5); resolve() } }) })
    expect(out).toEqual(['sync ', 'whole ', 'async'])
    expect(err).toEqual(['two', 'more'])
  })

  it('work on a page, which has no synchronous channel for files', async () => {
    const { fs } = await loadShim()
    const out = capture('stdout')
    fs.writeSync(1, 'logged at exit')
    expect(out).toEqual(['logged at exit'])
  })

  it('a write function that writes to the descriptor does not call itself', async () => {
    const { fs } = await loadShim('worker')
    let calls = 0
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => { calls++; fs.writeSync(1, Buffer.from(String(chunk))); return true })
    const original = vi.spyOn(Object.getPrototypeOf(process.stdout) as NodeJS.WriteStream, 'write').mockReturnValue(true)
    fs.writeSync(1, 'once')
    expect([calls, original.mock.calls.length]).toEqual([1, 1])
    spy.mockRestore()
  })

  it('answer a character device, refuse a read, and stay closed once closed', async () => {
    const { fs } = await loadShim('worker')
    for (const fd of [0, 1, 2]) {
      const stat = fs.fstatSync(fd)
      expect([stat.isCharacterDevice(), stat.isFile(), stat.isDirectory()]).toEqual([true, false, false])
    }
    expect(() => fs.readSync(1, Buffer.alloc(1))).toThrow(expect.objectContaining({ code: 'EBADF' }))
    expect(() => { fs.fsyncSync(1) }).toThrow(expect.objectContaining({ code: 'EINVAL' }))
    fs.closeSync(1)
    expect(() => fs.writeSync(1, 'x')).toThrow(expect.objectContaining({ code: 'EBADF', syscall: 'write' }))
  })
})

describe('descriptor 0', () => {
  it('reads what stdin has, is EAGAIN when it has nothing yet, and answers 0 at its end', async () => {
    const { fs } = await loadShim('worker')
    const stream = input()
    const buffer = Buffer.alloc(3)
    expect(() => fs.readSync(0, buffer)).toThrow(expect.objectContaining({ code: 'EAGAIN', syscall: 'read' }))
    stream.write('hello')
    expect([fs.readSync(0, buffer), buffer.toString()]).toEqual([3, 'hel'])
    expect([fs.readSync(0, buffer), buffer.toString('utf8', 0, 2)]).toEqual([2, 'lo'])
    stream.end()
    expect(fs.readSync(0, buffer)).toBe(0)
  })

  it('a callback read waits for input', async () => {
    const { fs } = await loadShim()
    const stream = input()
    const answered = new Promise<string>((resolve, reject) => {
      const buffer = Buffer.alloc(8)
      fs.read(0, buffer, 0, 8, null, (error, count) => { if (error !== null) reject(error); else resolve(buffer.toString('utf8', 0, count)) })
    })
    setTimeout(() => { stream.write('later') }, 5)
    expect(await answered).toBe('later')
  })

  it('readFileSync(0) reads to the end', async () => {
    const { fs } = await loadShim('worker')
    input().end('all of it')
    expect(fs.readFileSync(0, 'utf8')).toBe('all of it')
  })
})
