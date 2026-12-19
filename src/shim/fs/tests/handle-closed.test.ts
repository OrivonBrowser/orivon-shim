// What a closed `FileHandle` does, beside Node's: `fd` reads -1, every member fails EBADF with the message `file closed` and
// the syscall Node names for it (before it looks at its arguments), a second `close()` answers at once, and a close made
// while a call is in flight lets the call finish. Each case runs on the handle Node's `fs/promises.open` gives and on the
// shim's, over a file with the same content.

import { describe, expect, it } from 'vitest'
import { onBothSides, settle } from './support/both-sides.js'

const FILES = { 'r.txt': '0123456789' }

/** Every member that takes the handle's descriptor, called with the arguments Node needs to get as far as the descriptor. */
const MEMBERS: Array<[string, (handle: any) => Promise<unknown>]> = [
  ['read', async (h) => await h.read(Buffer.alloc(2), 0, 2, 0)],
  ['write', async (h) => await h.write(Buffer.from('x'), 0, 1, 0)],
  ['readv', async (h) => await h.readv([Buffer.alloc(2)], 0)],
  ['writev', async (h) => await h.writev([Buffer.from('x')], 0)],
  ['stat', async (h) => await h.stat()],
  ['truncate', async (h) => await h.truncate(0)],
  ['sync', async (h) => await h.sync()],
  ['datasync', async (h) => await h.datasync()],
  ['chmod', async (h) => await h.chmod(0o600)],
  ['chown', async (h) => await h.chown(1, 1)],
  ['utimes', async (h) => await h.utimes(1, 2)],
  ['readFile', async (h) => await h.readFile()],
  ['writeFile', async (h) => await h.writeFile('x')],
  ['appendFile', async (h) => await h.appendFile('x')],
  ['read with no arguments', async (h) => await h.read()],
  ['readv with a bad list', async (h) => await h.readv('x')],
  ['utimes with bad times', async (h) => await h.utimes({}, {})],
  ['chown with bad ids', async (h) => await h.chown('x')]
]

describe('a closed FileHandle', () => {
  it('reads fd -1 and fails every member EBADF, file closed, naming the call, as Node\'s does', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'), 'r+')
      const before = handle.fd >= 0
      await handle.close()
      const answers: Record<string, unknown> = { before, fd: handle.fd }
      for (const [name, run] of MEMBERS) answers[name] = await settle(async () => await run(handle))
      return answers
    })
    expect(shim).toEqual(node)
    expect((node as Record<string, { threw: { code: string, message: string } }>).read?.threw).toMatchObject({ code: 'EBADF', message: 'file closed' })
  })

  it('closes twice with one \'close\' event, the second call answering at once', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const events: string[] = []
      handle.on('close', () => { events.push('close') })
      const first = handle.close()
      const second = handle.close()
      const answers = [await first, await second, await handle.close()]
      return { events, answers, same: first === second }
    })
    expect(shim).toEqual(node)
  })

  it('can be closed taken off the handle, and by Symbol.asyncDispose', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const first = await side.promises.open(side.path('r.txt'))
      const { close } = first
      await close()
      const second = await side.promises.open(side.path('r.txt'))
      await second[Symbol.asyncDispose]()
      return [first.fd, second.fd]
    })
    expect(shim).toEqual(node)
    expect(node).toEqual([-1, -1])
  })

  it('lets a call already started finish, and reads -1 only once it has', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const buffer = Buffer.alloc(3)
      const reading = handle.read(buffer, 0, 3, 0)
      const closing = handle.close()
      const during = handle.fd >= 0
      const read = await reading
      await closing
      return { during, bytesRead: read.bytesRead, text: buffer.toString(), after: handle.fd }
    })
    expect(shim).toEqual(node)
    expect(node).toEqual({ during: true, bytesRead: 3, text: '012', after: -1 })
  })

  it('answers a call made after close() while one is still in flight, as Node\'s does (the handle is closed once the call ends)', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const reading = handle.read(Buffer.alloc(3), 0, 3, 0)
      const closing = handle.close()
      const late = await settle(async () => (await handle.read(Buffer.alloc(2), 0, 2, 0)).bytesRead)
      await reading
      await closing
      return { late, after: await settle(async () => await handle.stat()) }
    })
    expect(shim).toEqual(node)
  })
})
