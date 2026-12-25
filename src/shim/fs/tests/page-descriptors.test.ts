// Descriptors of the synchronous family on a page, whose channel has only calls by path, beside Node: through the helper
// once it is up, by path before it, and what is on the disk when something goes wrong.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAP, openPage, type Page } from './support/page-sync-agent.js'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'

let root: string
let twin: string
let page: Page | undefined

beforeEach(() => {
  root = node.mkdtempSync(join(tmpdir(), 'orivon-page-files-'))
  twin = node.mkdtempSync(join(tmpdir(), 'orivon-page-files-node-'))
  vi.resetModules()
})

afterEach(async () => {
  await page?.close()
  page = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  node.rmSync(root, { recursive: true, force: true })
  node.rmSync(twin, { recursive: true, force: true })
})

type Fs = typeof import('../fs.js')

async function load (helper: boolean, options: { readonly dies?: string, readonly full?: string } = {}): Promise<{ fs: Fs, agent: typeof import('../sync-agent.js') }> {
  page = openPage(root, options)
  const fs = await import('../fs.js')
  const agent = await import('../sync-agent.js')
  // As on a page's main thread, which may not wait and writes what it may behind a call.
  vi.stubGlobal('document', {})
  vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
  if (helper) {
    agent.startSyncAgent(page.create)
    await agent.syncAgentReady()
  }
  return { fs, agent }
}

const turn = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 5))
const onDisk = (name: string): string => node.readFileSync(join(root, name), 'utf8')

/** Every answer and every error code a script gets, from either `fs`. */
function transcript (fs: typeof node, at: (name: string) => string): unknown[] {
  const out: unknown[] = []
  const say = (label: string, run: () => unknown): void => {
    try {
      out.push([label, run()])
    } catch (error) {
      out.push([label, 'throws', (error as { code?: string }).code, (error as { syscall?: string }).syscall])
    }
  }
  const read = (fd: number, length: number, position: number | null): [number, string] => {
    const buffer = Buffer.alloc(length, '.')
    const count = fs.readSync(fd, buffer, 0, length, position)
    return [count, buffer.toString()]
  }
  say('open a missing file', () => fs.openSync(at('missing'), 'r'))
  say('open r+ a missing file', () => fs.openSync(at('missing'), 'r+'))
  say('open in a missing folder', () => fs.openSync(at('no/file'), 'w'))
  fs.mkdirSync(at('folder'))
  say('open a folder to write', () => fs.openSync(at('folder'), 'w'))
  const dir = fs.openSync(at('folder'), 'r')
  say('read a folder', () => read(dir, 4, null))
  say('fsync a folder', () => { fs.fsyncSync(dir) })
  fs.closeSync(dir)

  const fd = fs.openSync(at('a'), 'w+')
  say('write', () => fs.writeSync(fd, 'hello world'))
  say('read at the cursor, which is at the end', () => read(fd, 5, null))
  say('read at 0', () => read(fd, 5, 0))
  say('write at 6', () => fs.writeSync(fd, Buffer.from('there'), 0, 5, 6))
  say('read all', () => read(fd, 20, 0))
  say('size', () => fs.fstatSync(fd).size)
  say('write past the end', () => fs.writeSync(fd, 'x', 20))
  say('the gap reads as zeros', () => read(fd, 22, 0))
  say('truncate', () => { fs.ftruncateSync(fd, 5) })
  say('after truncate', () => read(fd, 20, 0))
  say('grow by truncate', () => { fs.ftruncateSync(fd, 8) })
  say('after growing', () => read(fd, 20, 0))
  say('writev', () => fs.writevSync(fd, [Buffer.from('ab'), Buffer.from('cd')], 0))
  say('readv', () => { const views = [Buffer.alloc(3), Buffer.alloc(3)]; return [fs.readvSync(fd, views, 0), views.map(String)] })
  say('fchmod', () => { fs.fchmodSync(fd, 0o600) })
  say('futimes', () => { fs.futimesSync(fd, 1000, 2000); return fs.fstatSync(fd).mtimeMs })
  say('fdatasync', () => { fs.fdatasyncSync(fd) })
  fs.closeSync(fd)
  // Node is asked of a number nothing has open: the helper's thread, starting meanwhile, may have been given `fd` again,
  // and closing that one ends the process.
  const closed = fs === node ? 9999 : fd
  say('closed', () => read(closed, 1, 0))
  say('close twice', () => { fs.closeSync(closed) })
  say('exclusive on an existing file', () => fs.openSync(at('a'), 'wx'))

  const only = fs.openSync(at('a'), 'r')
  say('write to a read descriptor', () => fs.writeSync(only, 'no'))
  say('truncate a read descriptor', () => { fs.ftruncateSync(only, 0) })
  fs.closeSync(only)
  const writeOnly = fs.openSync(at('a'), 'w')
  say('read a write descriptor', () => read(writeOnly, 1, 0))
  fs.closeSync(writeOnly)

  fs.appendFileSync(at('log'), 'one\n')
  fs.appendFileSync(at('log'), 'two\n')
  say('appended', () => fs.readFileSync(at('log'), 'utf8'))
  const log = fs.openSync(at('log'), 'a+')
  say('append ignores the position', () => fs.writeSync(log, 'three\n', 0))
  say('append read', () => read(log, 30, 0))
  fs.closeSync(log)

  const first = fs.openSync(at('two'), 'w+')
  const second = fs.openSync(at('two'), 'r')
  fs.writeSync(first, 'seen by both')
  say('the other descriptor sees it', () => read(second, 12, 0))
  say('by path too', () => fs.readFileSync(at('two'), 'utf8'))
  say('stat too', () => fs.statSync(at('two')).size)
  fs.renameSync(at('two'), at('moved'))
  fs.writeSync(first, '!')
  say('open across a rename', () => read(second, 20, 0))
  say('the new name', () => fs.readFileSync(at('moved'), 'utf8'))
  fs.unlinkSync(at('moved'))
  say('open across an unlink', () => read(second, 20, 0))
  say('write after an unlink', () => fs.writeSync(first, '?'))
  say('read after it', () => read(second, 20, 0))
  say('the name is free', () => fs.existsSync(at('moved')))
  fs.closeSync(first)
  fs.closeSync(second)
  say('it did not come back', () => fs.existsSync(at('moved')))

  say('writeFileSync with a flag', () => { fs.writeFileSync(at('flag'), 'x', { flag: 'wx' }); return fs.readFileSync(at('flag'), 'utf8') })
  say('again', () => { fs.writeFileSync(at('flag'), 'x', { flag: 'wx' }) })
  return out
}

describe.each([['with the helper up', true], ['before the helper is up', false]])('descriptors on a page %s', (_name, helper) => {
  // Beside Node on this machine's disk.
  it.runIf(HOST_IS_LINUX)('answer as Node does', async () => {
    const { fs } = await load(helper)
    const expected = transcript(node, (name) => join(twin, name))
    const got = transcript(fs as unknown as typeof node, (name) => name)
    // futimes is kept by the shim; fchmod keeps no mode. Every other answer is Node's.
    expect(got).toEqual(expected)
  })

  it('keeps both of a write not yet answered and a writeSync behind it', async () => {
    const { fs } = await load(helper)
    const fd = fs.openSync('both', 'w')
    const first = new Promise<void>((resolve, reject) => { fs.write(fd, 'first\n', (error) => { if (error === null) resolve(); else reject(error) }) })
    fs.writeSync(fd, 'second\n')
    await first
    fs.closeSync(fd)
    expect(onDisk('both')).toBe('first\nsecond\n')
  })

  it('fails ENOENT in a folder that is not there, though the host\'s write would make it', async () => {
    const { fs } = await load(helper)
    const calls = [
      () => { fs.writeFileSync('no/file', 'x') }, () => { fs.appendFileSync('no/file', 'x') }, () => { fs.openSync('no/file', 'w') },
      () => { fs.writeFileSync('from', 'x'); fs.copyFileSync('from', 'no/file') }
    ]
    for (const call of calls) expect(call).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    expect(node.existsSync(join(root, 'no'))).toBe(false)
  })

  it('leaves on the disk what fsyncSync, closeSync and an uncaught error leave in Node', async () => {
    const { fs } = await load(helper)
    const synced = fs.openSync('synced', 'w')
    fs.writeSync(synced, 'synced bytes')
    fs.fsyncSync(synced)
    expect(onDisk('synced')).toBe('synced bytes')
    const closed = fs.openSync('closed', 'w')
    fs.writeSync(closed, 'closed bytes')
    fs.closeSync(closed)
    expect(onDisk('closed')).toBe('closed bytes')
    expect(() => {
      fs.writeSync(fs.openSync('thrown', 'w'), 'written before the throw')
      throw new Error('uncaught')
    }).toThrow('uncaught')
    await vi.waitFor(() => { expect(onDisk('thrown')).toBe('written before the throw') })
    fs.closeSync(synced)
  })

  it('has on the disk what was written when the tab closes right after writeSync', async () => {
    const { fs, agent } = await load(helper)
    const fd = fs.openSync('tab', 'w')
    fs.writeSync(fd, 'the last words')
    agent.pageHiding(false)
    // Read at once: no turn of the loop, as a page that is going has none.
    expect(onDisk('tab')).toBe('the last words')
  })
})

describe('with the helper up', () => {
  it('reads and writes a file over the cap in parts, and keeps order over 8 MiB of small writes', async () => {
    const { fs } = await load(true)
    const size = 3 * CAP + 123
    const data = Buffer.alloc(size)
    for (let i = 0; i < size; i += 997) data[i] = i % 251
    const fd = fs.openSync('big', 'w+')
    for (let at = 0; at < size; at += 70_000) fs.writeSync(fd, data, at, Math.min(70_000, size - at))
    const back = Buffer.alloc(size)
    let done = 0
    while (done < size) {
      const count = fs.readSync(fd, back, done, Math.min(65_536, size - done), done)
      if (count === 0) break
      done += count
    }
    expect(back.equals(data)).toBe(true)
    fs.writeSync(fd, 'patched', CAP - 3)
    const around = Buffer.alloc(13)
    fs.readSync(fd, around, 0, 13, CAP - 6)
    data.write('patched', CAP - 3)
    expect(around.equals(data.subarray(CAP - 6, CAP + 7))).toBe(true)
    fs.closeSync(fd)
    expect(node.readFileSync(join(root, 'big')).equals(data)).toBe(true)
  })

  it('does not block for a write: the bytes are posted', async () => {
    const { fs } = await load(true)
    const fd = fs.openSync('fast', 'w')
    page!.calls.length = 0
    for (let i = 0; i < 500; i++) fs.writeSync(fd, 'x')
    expect(page!.calls).toEqual([])
    fs.closeSync(fd)
    expect(onDisk('fast')).toBe('x'.repeat(500))
  })

  it('sees at the next task what another realm appends', async () => {
    const { fs } = await load(true)
    node.writeFileSync(join(root, 'follow'), 'one')
    const fd = fs.openSync('follow', 'r')
    const buffer = Buffer.alloc(16)
    expect(fs.readSync(fd, buffer, 0, 16, null)).toBe(3)
    node.appendFileSync(join(root, 'follow'), 'two')
    expect(fs.readSync(fd, buffer, 0, 16, null)).toBe(3)
    expect(buffer.subarray(0, 3).toString()).toBe('two')
    node.writeFileSync(join(root, 'follow'), 'ONETWO!')
    await turn()
    expect(fs.readSync(fd, buffer, 0, 16, 0)).toBe(7)
    expect(buffer.subarray(0, 7).toString()).toBe('ONETWO!')
  })

  it('takes the synchronous calls on a descriptor the callback family opened', async () => {
    const { fs } = await load(true)
    node.writeFileSync(join(root, 'opened'), 'abc')
    const fd = await new Promise<number>((resolve, reject) => { fs.open('opened', 'r+', (error, opened) => { if (error !== null) reject(error); else resolve(opened as number) }) })
    fs.writeSync(fd, 'XY', 1)
    fs.fsyncSync(fd)
    expect(onDisk('opened')).toBe('aXY')
    fs.closeSync(fd)
  })

  it('shares one file with the callback family', async () => {
    const { fs } = await load(true)
    const handle = await fs.promises.open('both', 'w+')
    fs.writeSync(handle.fd, 'sync ')
    await handle.write('async', 5)
    const buffer = Buffer.alloc(10)
    expect(fs.readSync(handle.fd, buffer, 0, 10, 0)).toBe(10)
    expect(buffer.toString()).toBe('sync async')
    fs.writeSync(handle.fd, 'SYNC', 0)
    expect((await handle.read(Buffer.alloc(4), 0, 4, 0)).buffer.toString()).toBe('SYNC')
    await handle.close()
  })

  it('writes by path what a helper that died had not confirmed', async () => {
    const { fs } = await load(true, { dies: 'half' })
    node.writeFileSync(join(root, 'half'), 'old-')
    const fd = fs.openSync('half', 'r+')
    fs.writeSync(fd, 'all of these bytes', 4)
    let now = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => { now += 20_000; return now })
    fs.fsyncSync(fd)
    expect(onDisk('half')).toBe('old-all of these bytes')
    fs.writeSync(fd, '.', 22)
    fs.closeSync(fd)
    expect(onDisk('half')).toBe('old-all of these bytes.')
  })

  it('writes by path, once, what was appended when the helper dies between two tasks', async () => {
    const { fs } = await load(true)
    const fd = fs.openSync('log', 'a')
    fs.writeSync(fd, 'first|')
    fs.fsyncSync(fd)
    fs.writeSync(fd, 'second|')
    await turn()
    await page!.kill()
    fs.fsyncSync(fd)
    expect(onDisk('log')).toBe('first|second|')
  })

  it('throws, and keeps quiet about nothing, when the bytes of a dead helper cannot be written by path', async () => {
    const { fs } = await load(true, { dies: 'large' })
    node.writeFileSync(join(root, 'large'), Buffer.alloc(CAP + 1))
    const fd = fs.openSync('large', 'r+')
    fs.writeSync(fd, 'lost', 0)
    let now = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => { now += 20_000; return now })
    expect(() => { fs.fsyncSync(fd) }).toThrow(expect.objectContaining({ code: 'EIO' }))
  })

  it('throws a write the disk refused at the next call that waits, and once', async () => {
    const { fs } = await load(true, { full: 'refused' })
    const fd = fs.openSync('refused', 'w')
    expect(fs.writeSync(fd, 'x')).toBe(1)
    expect(() => { fs.fsyncSync(fd) }).toThrow(expect.objectContaining({ code: 'ENOSPC', syscall: 'fsync' }))
    fs.fsyncSync(fd)
    fs.writeSync(fd, 'y')
    expect(() => { fs.closeSync(fd) }).toThrow(expect.objectContaining({ code: 'ENOSPC', syscall: 'close' }))
  })

  it('writes a synchronous Utf8Stream on the page', async () => {
    const { fs } = await load(true)
    const stream = new fs.Utf8Stream({ dest: 'utf8', sync: true })
    stream.write('line one\n')
    stream.write('line two\n')
    stream.flushSync()
    stream.end()
    await vi.waitFor(() => { expect(onDisk('utf8')).toBe('line one\nline two\n') })
  })
})

describe('before the helper is up', () => {
  it('refuses a held file over the cap, as the page\'s channel does', async () => {
    const { fs } = await load(false)
    node.writeFileSync(join(root, 'large'), Buffer.alloc(CAP + 1))
    const fd = fs.openSync('large', 'r')
    expect(() => fs.readSync(fd, Buffer.alloc(4))).toThrow(expect.objectContaining({ code: 'ERR_ORIVON_FS_SYNC_UNSUPPORTED' }))
    fs.closeSync(fd)
  })

  it('moves to the helper once it is up, losing nothing', async () => {
    const { fs, agent } = await load(false)
    const fd = fs.openSync('early', 'w')
    fs.writeSync(fd, 'before ')
    agent.startSyncAgent(page!.create)
    await agent.syncAgentReady()
    fs.writeSync(fd, 'after')
    fs.closeSync(fd)
    expect(onDisk('early')).toBe('before after')
  })
})
