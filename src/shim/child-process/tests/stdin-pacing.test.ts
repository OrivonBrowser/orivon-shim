// What a parent writes to a child's stdin over messages, or wires to it from a stream, waits for the child to read it.

import { PassThrough, Readable } from 'stream'
import { describe, expect, it } from 'vitest'
import { InputQueue } from '../../wasix/kernel/input.js'
import { PIPE_BYTES } from '../../worker/stdin-pipe.js'
import { messageStdin } from '../../worker/stdin-stream.js'
import { ChildInput } from '../child-input.js'
import { readFrom } from '../stdio.js'

const chunk = new Uint8Array(PIPE_BYTES)

function messages (): { input: ChildInput, posted: unknown[] } {
  const posted: unknown[] = []
  return { input: new ChildInput((message) => { posted.push(message) }, { inherit: false, messages: true }), posted }
}

describe('a child fed by messages', () => {
  it('holds a write while the child is more than a pipe behind, and lets it go once it has read', () => {
    const { input } = messages()
    input.acked(0)
    let done = 0
    input.write(chunk, () => { done++ })
    expect(done).toBe(1)
    input.write(chunk, () => { done++ })
    expect(done).toBe(1)
    input.acked(PIPE_BYTES)
    expect(done).toBe(2)
  })

  it('lets a waiting write go when the child is gone', () => {
    const { input } = messages()
    input.acked(0)
    let done = 0
    input.write(new Uint8Array(PIPE_BYTES * 2), () => { done++ })
    expect(done).toBe(0)
    input.close()
    expect(done).toBe(1)
    input.write(chunk, () => { done++ })
    expect(done).toBe(2)
  })

  it('does not wait for a child that never says what it has read', () => {
    const { input, posted } = messages()
    let done = 0
    input.write(new Uint8Array(PIPE_BYTES * 2), () => { done++ })
    input.write(chunk, () => { done++ })
    expect(done).toBe(2)
    expect(posted).toHaveLength(2)
  })
})

describe('process.stdin fed by messages', () => {
  it('says a chunk was read at once while there is room', () => {
    const acks: number[] = []
    const { feed } = messageStdin((bytes) => { acks.push(bytes) })
    feed(new Uint8Array(3))
    expect(acks).toEqual([3])
  })

  it('says so only once an unread stream is read', async () => {
    const acks: number[] = []
    const { stream, feed } = messageStdin((bytes) => { acks.push(bytes) })
    feed(chunk)
    feed(chunk)
    const before = acks.reduce((sum, bytes) => sum + bytes, 0)
    expect(before).toBeLessThan(chunk.length * 2)
    let read = 0
    stream.on('data', (data: Uint8Array) => { read += data.length })
    feed(null)
    await new Promise((resolve) => stream.on('end', resolve))
    expect(read).toBe(chunk.length * 2)
    expect(acks.reduce((sum, bytes) => sum + bytes, 0)).toBe(chunk.length * 2)
  })

  it('a program kernel queue says what was taken', () => {
    const taken: number[] = []
    const queue = new InputQueue((bytes) => { taken.push(bytes) })
    queue.push(new Uint8Array(10))
    expect(taken).toEqual([])
    queue.take(4)
    expect(taken).toEqual([4])
  })
})

describe('a stream or a socket wired to a child', () => {
  it('is paused until what was read is taken', async () => {
    const source = new PassThrough()
    const got: string[] = []
    let take: (() => void) | undefined
    let ended = false
    readFrom({ kind: 'stream', stream: source }, (data, taken) => { got.push(Buffer.from(data).toString()); take = taken }, () => { ended = true })
    source.write('a')
    source.write('b')
    source.end()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(got).toEqual(['a'])
    take!()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(got).toEqual(['a', 'b'])
    take!()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ended).toBe(true)
  })

  it('flows on where what is read is taken at once', async () => {
    let got = ''
    await new Promise<void>((resolve) => {
      readFrom({ kind: 'stream', stream: Readable.from(['a', 'b', 'c']) }, (data, taken) => { got += Buffer.from(data).toString(); taken() }, resolve)
    })
    expect(got).toBe('abc')
  })
})
