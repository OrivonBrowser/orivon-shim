// `FileHandle#readableWebStream`, beside Node's: a byte stream that reads the handle from where it stands, in chunks of
// up to 16 KiB; `autoClose` closes the handle at the end; the handle may be given to a stream once; closing the handle ends the
// stream. Each case runs on the handle Node's `fs/promises.open` gives and on the shim's.

import { describe, expect, it } from 'vitest'
import { onBothSides, settle, sleep } from './support/both-sides.js'

const BIG = 'abcdefghij'.repeat(4000)
const FILES = { 'r.txt': '0123456789', 'big.txt': BIG }

async function collect (stream: ReadableStream<Uint8Array>): Promise<number[]> {
  const sizes: number[] = []
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) sizes.push(chunk.byteLength)
  return sizes
}

describe('FileHandle#readableWebStream', () => {
  it('reads the rest of the file in chunks of up to 16 KiB and leaves the handle open', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('big.txt'))
      await handle.read(Buffer.alloc(5), 0, 5)
      const stream = handle.readableWebStream()
      const sizes = await collect(stream)
      const open = handle.fd >= 0
      const again = await settle(async () => (await handle.read(Buffer.alloc(3), 0, 3, 0)).bytesRead)
      await handle.close()
      return { kind: stream.constructor.name, locked: stream.locked, sizes, open, again, after: handle.fd }
    })
    expect(shim).toEqual(node)
    expect((node as { sizes: number[] }).sizes).toEqual([16384, 16384, 7227])
  })

  it('closes the handle at the end with autoClose, and the bytes are the file\'s', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const parts: string[] = []
      for await (const chunk of handle.readableWebStream({ autoClose: true }) as unknown as AsyncIterable<Uint8Array>) parts.push(Buffer.from(chunk).toString())
      return { parts, fd: handle.fd }
    })
    expect(shim).toEqual(node)
    expect(node).toEqual({ parts: ['0123456789'], fd: -1 })
  })

  it('answers a byte reader in the sizes it gives', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const reader = handle.readableWebStream().getReader({ mode: 'byob' })
      const first = await reader.read(new Uint8Array(4))
      const second = await reader.read(new Uint8Array(20))
      const third = await reader.read(new Uint8Array(4))
      await handle.close()
      return [Buffer.from(first.value as Uint8Array).toString(), first.done, Buffer.from(second.value as Uint8Array).toString(), second.done, third.value?.byteLength, third.done]
    })
    expect(shim).toEqual(node)
  })

  it('is allowed once, even after the stream has ended or the first call failed on its options, and refuses a closed handle', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const first = await settle(() => handle.readableWebStream({ autoClose: 'yes' } as never))
      const second = await settle(() => handle.readableWebStream())
      const other = await side.promises.open(side.path('r.txt'))
      await collect(other.readableWebStream())
      const afterEnd = await settle(() => other.readableWebStream())
      await other.close()
      const closed = await settle(() => other.readableWebStream())
      const third = await side.promises.open(side.path('r.txt'))
      const closing = third.close()
      const whileClosing = await settle(() => third.readableWebStream())
      await closing
      await handle.close()
      return { first, second, afterEnd, closed, whileClosing }
    })
    expect(shim).toEqual(node)
    expect(node).toMatchObject({ second: { threw: { code: 'ERR_INVALID_STATE', message: 'Invalid state: The FileHandle is locked' } } })
  })

  it('reads its options as Node does, and warns about a type that is not bytes', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const warnings: string[] = []
      const onWarning = (warning: Error): void => { warnings.push(`${warning.name}: ${warning.message}`) }
      process.on('warning', onWarning)
      try {
        const answers: unknown[] = []
        for (const options of [5, null, 'x', [], { type: 'bytes' }, { type: 'text' }]) {
          const handle = await side.promises.open(side.path('r.txt'))
          answers.push(await settle(() => { const stream = handle.readableWebStream(options as never); return stream.constructor.name }))
          await handle.close()
        }
        await sleep(20)
        return { answers, warnings }
      } finally {
        process.off('warning', onWarning)
      }
    })
    expect(shim).toEqual(node)
    expect((node as { warnings: string[] }).warnings).toHaveLength(1)
  })

  it('ends when the handle is closed, a read in progress or not, and is cancelled by the reader', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const closed = await side.promises.open(side.path('r.txt'))
      const events: string[] = []
      closed.on('close', () => { events.push('close') })
      const reader = closed.readableWebStream().getReader()
      const first = await reader.read()
      await closed.close()
      const next = await reader.read()
      const afterClose = [first.done, first.value?.byteLength, next.done, closed.fd, events]
      const kept = await side.promises.open(side.path('r.txt'))
      await kept.readableWebStream().cancel()
      const stillOpen = (await kept.read(Buffer.alloc(2), 0, 2, 0)).bytesRead
      await kept.close()
      const auto = await side.promises.open(side.path('r.txt'))
      await auto.readableWebStream({ autoClose: true }).cancel()
      return { afterClose, stillOpen, autoClosed: auto.fd }
    })
    expect(shim).toEqual(node)
  })

  it('does not stop the handle being read by its other members while it is a stream', async () => {
    const { node, shim } = await onBothSides(FILES, async (side) => {
      const handle = await side.promises.open(side.path('r.txt'))
      const stream = handle.readableWebStream()
      const viaHandle = [(await handle.read(Buffer.alloc(3), 0, 3, 0)).bytesRead, String(await handle.readFile('utf8'))]
      const rest = await collect(stream)
      await handle.close()
      return { viaHandle, rest }
    })
    expect(shim).toEqual(node)
  })
})
