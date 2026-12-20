// A transfer must never empty the allocation pool every small Buffer is cut from. Node marks each pool untransferable, so
// `postMessage` and `structuredClone` refuse it with a `DataCloneError`; the shim's own ports and its `Worker` do the same,
// and a transfer the shim cannot see (the page's own `postMessage`, a byte stream) is survived by cutting a new pool.

import { MessageChannel as NodeMessageChannel, isMarkedAsUntransferable as nodeIsMarked } from 'node:worker_threads'
import { Buffer as NodeBuffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { Buffer } from '../buffer.js'
import { MessageChannel, isMarkedAsUntransferable, markAsUntransferable } from '../worker-threads.js'

/** The name, code and message of what a call throws. */
function refusal (call: () => unknown): { name: string, code: number, message: string } | undefined {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as DOMException
    expect(error).toBeInstanceOf(DOMException)
    return { name, code, message }
  }
  return undefined
}

const NODE_REFUSES = { name: 'DataCloneError', code: 25, message: 'Cannot transfer object of unsupported type.' }

describe('the allocation pool and a transfer list', () => {
  it('is marked untransferable, and a Buffer of its own memory is not', () => {
    expect(isMarkedAsUntransferable(Buffer.from('abc').buffer)).toBe(true)
    expect(isMarkedAsUntransferable(Buffer.alloc(10).buffer)).toBe(false)
    expect(isMarkedAsUntransferable(Buffer.allocUnsafeSlow(10).buffer)).toBe(false)
    expect(nodeIsMarked(NodeBuffer.from('abc').buffer)).toBe(true)
  })

  it("is refused by the shim's port as Node refuses it, and every later allocation still works", () => {
    const nodeChannel = new NodeMessageChannel()
    const nodeBuffer = NodeBuffer.from('abc')
    expect(refusal(() => { nodeChannel.port1.postMessage(nodeBuffer, [nodeBuffer.buffer]) })).toEqual(NODE_REFUSES)
    nodeChannel.port1.close()

    const { port1 } = new MessageChannel()
    const pooled = Buffer.from('abc')
    const earlier = Buffer.from('earlier')
    expect(refusal(() => { port1.postMessage(pooled, [pooled.buffer]) })).toEqual(NODE_REFUSES)
    expect(refusal(() => { port1.postMessage(pooled, { transfer: [pooled.buffer] }) })).toEqual(NODE_REFUSES)
    expect(pooled.buffer.byteLength).toBe(8192)
    expect(earlier.toString()).toBe('earlier')
    expect(Buffer.from('y').toString()).toBe('y')
    expect(Buffer.from([1, 2, 3])).toEqual(Buffer.from([1, 2, 3]))
    expect(Buffer.allocUnsafe(10)).toHaveLength(10)
    expect(Buffer.concat([Buffer.from('a'), Buffer.from('b')]).toString()).toBe('ab')
    port1.close()
  })

  it('is refused for any object marked untransferable, and a copy sent without a transfer list still crosses', () => {
    const { port1, port2 } = new MessageChannel()
    const own = new ArrayBuffer(8)
    markAsUntransferable(own)
    expect(refusal(() => { port1.postMessage(own, [own]) })).toEqual(NODE_REFUSES)
    expect(own.byteLength).toBe(8)
    const plain = new ArrayBuffer(8)
    expect(() => { port1.postMessage(plain, [plain]) }).not.toThrow()
    expect(plain.byteLength).toBe(0)
    expect(() => { port1.postMessage(Buffer.from('abc')) }).not.toThrow()
    port1.close()
    port2.close()
  })

  it('is survived when something the shim cannot see transfers it: the next allocation cuts a new pool', () => {
    const { port1 } = new globalThis.MessageChannel()
    const makers: Array<[string, () => Uint8Array]> = [
      ['from(string)', () => Buffer.from('y')],
      ['from(array)', () => Buffer.from([1, 2, 3])],
      ['allocUnsafe', () => Buffer.allocUnsafe(10)],
      ['concat', () => Buffer.concat([Buffer.from('a'), Buffer.from('b')])]
    ]
    for (const [name, make] of makers) {
      const pooled = Buffer.from('abc')
      const detached = pooled.buffer
      port1.postMessage(pooled, [detached])
      expect(detached.byteLength, name).toBe(0)
      expect(pooled, name).toHaveLength(0)
      const made = make()
      expect(made.length, name).toBeGreaterThan(0)
      expect(made.buffer, name).not.toBe(detached)
      expect(made.buffer.byteLength, name).toBe(8192)
    }
    expect(Buffer.from('é').toString()).toBe('é')
    port1.close()
  })
})
