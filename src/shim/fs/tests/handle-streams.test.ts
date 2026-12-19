// `FileHandle#createReadStream` and `#createWriteStream`, beside Node's: the stream reads or writes the handle from where it
// stands (or from `start`), keeps it open until the stream is destroyed, and then closes it unless `autoClose` is false;
// closing the handle ends the stream. Each case runs on the handle Node's `fs/promises.open` gives and on the shim's.

import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { onBothSides, settle, sleep } from './support/both-sides.js'

const FILES = { 'r.txt': '0123456789' }

async function text (stream: AsyncIterable<unknown>): Promise<string> {
  const parts: string[] = []
  for await (const chunk of stream) parts.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString())
  return parts.join('')
}

describe('FileHandle#createReadStream', () => {
  it('reads from where the handle stands, then closes the handle: the handle\'s \'close\' comes before the stream\'s', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      await handle.read(Buffer.alloc(4), 0, 4)
      const events: string[] = []
      handle.on('close', () => { events.push('handle close') })
      const stream = handle.createReadStream()
      stream.on('close', () => { events.push('stream close') })
      const fields = [stream.fd === handle.fd, stream.path, stream.flags, stream.mode, stream.pending, stream.autoClose, stream.constructor.name]
      const data = await text(stream)
      await sleep(20)
      return { fields, data, events, handle: handle.fd, stream: stream.fd }
    })
    expect(shim).toEqual(node)
    expect(node).toMatchObject({ data: '456789', events: ['handle close', 'stream close'], handle: -1, stream: null })
  })

  it('takes start, end, encoding and highWaterMark, and a string as the options is no option', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const chunks: unknown[] = []
      const handle = await side.promises.open(side.path('r.txt'))
      for await (const chunk of handle.createReadStream({ start: 2, end: 5, encoding: 'utf8', highWaterMark: 3 })) chunks.push(chunk)
      const plain = await side.promises.open(side.path('r.txt'))
      const first: unknown[] = []
      for await (const chunk of plain.createReadStream('utf8' as never)) first.push(typeof chunk === 'string' ? 'string' : chunk.constructor.name)
      return { chunks, first }
    })
    expect(shim).toEqual(node)
    expect((node as { chunks: unknown[] }).chunks).toEqual(['234', '5'])
    expect((node as { first: unknown[] }).first).toEqual(['Buffer'])
  })

  it('keeps the handle open with autoClose false, and the handle closes when asked', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const data = await text(handle.createReadStream({ autoClose: false }))
      await sleep(20)
      const open = handle.fd >= 0
      const again = (await handle.read(Buffer.alloc(3), 0, 3, 0)).bytesRead
      await handle.close()
      return { data, open, again, after: handle.fd }
    })
    expect(shim).toEqual(node)
  })

  it('is closed with the handle: close() ends the stream and the handle', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const stream = handle.createReadStream()
      await sleep(20)
      const closed = once(stream, 'close')
      await handle.close()
      await closed
      return [handle.fd, stream.fd, stream.destroyed]
    })
    expect(shim).toEqual(node)
  })

  it('destroying the stream closes the handle', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const stream = handle.createReadStream()
      stream.destroy()
      await once(stream, 'close')
      return handle.fd
    })
    expect(shim).toEqual(node)
    expect(node).toBe(-1)
  })

  it('throws, as Node\'s does, for a handle that is closed or options it cannot read, and leaves the handle usable', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const closed = await side.promises.open(side.path('r.txt'))
      await closed.close()
      const handle = await side.promises.open(side.path('r.txt'))
      const answers = {
        closedRead: await settle(() => closed.createReadStream()),
        closedWrite: await settle(() => closed.createWriteStream()),
        start: await settle(() => handle.createReadStream({ start: -1 })),
        order: await settle(() => handle.createReadStream({ start: 5, end: 2 })),
        flush: await settle(() => handle.createWriteStream({ flush: 'x' as never }))
      }
      const stillUsable = (await handle.read(Buffer.alloc(2), 0, 2, 0)).bytesRead
      // Node keeps a listener and a claim on the handle for each stream it refused to make, so its close would never finish: it is not waited for.
      handle.removeAllListeners('close')
      await Promise.race([handle.close(), sleep(50)])
      return { answers, stillUsable }
    })
    expect(shim).toEqual(node)
  })
})

describe('FileHandle#createWriteStream', () => {
  it('writes from start, then closes the handle', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'), 'r+')
      const stream = handle.createWriteStream({ start: 3 })
      const fields = [stream.fd === handle.fd, stream.path, stream.flags, stream.pending, stream.autoClose, stream.bytesWritten, stream.constructor.name]
      stream.write('XY')
      stream.end('Z')
      await once(stream, 'close')
      return { fields, file: await side.read('r.txt'), fd: handle.fd, written: stream.bytesWritten }
    })
    expect(shim).toEqual(node)
    expect(node).toMatchObject({ file: '012XYZ6789', fd: -1, written: 3 })
  })

  it('writes at the handle\'s position without start, and at the end of a file opened to append', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'), 'r+')
      await handle.read(Buffer.alloc(8), 0, 8)
      const stream = handle.createWriteStream()
      stream.end('ab')
      await once(stream, 'close')
      const appender = await side.promises.open(side.path('r.txt'), 'a')
      const appending = appender.createWriteStream()
      appending.end('END')
      await once(appending, 'close')
      return await side.read('r.txt')
    })
    expect(shim).toEqual(node)
    expect(node).toBe('01234567abEND')
  })

  it('keeps the handle open with autoClose false, and writes through flush', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'), 'r+')
      const stream = handle.createWriteStream({ autoClose: false, flush: true })
      stream.end('QQ')
      await once(stream, 'finish')
      await sleep(20)
      const open = handle.fd >= 0
      const file = await side.read('r.txt')
      stream.destroy()
      await once(stream, 'close')
      return { open, file, after: handle.fd }
    })
    expect(shim).toEqual(node)
    expect(node).toEqual({ open: true, file: 'QQ23456789', after: -1 })
  })

  it('reports a write the handle refuses, and closes the handle', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'), 'r')
      const stream = handle.createWriteStream()
      const failed = new Promise<unknown>((resolve) => { stream.on('error', (error: Error & { code?: string, syscall?: string }) => { resolve([error.code, error.syscall]) }) })
      const closed = new Promise<void>((resolve) => { stream.on('close', () => { resolve() }) })
      stream.end('x')
      const error = await failed
      await closed
      return { error, fd: handle.fd }
    })
    expect(shim).toEqual(node)
  })
})
