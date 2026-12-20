// `FileHandle#read`, `#write`, `#writeFile`, `#appendFile` and `#readFile` in every form Node's take, beside Node's own. Each case
// runs on a fresh handle of a file holding `0123456789`, on Node's `fs/promises` and on the shim's over a real folder, and the
// answer (or the error's name, code and message) and the file afterwards are held equal. A case that Node itself cannot answer
// (a fractional `length` aborts its process) is not here.

import { describe, expect, it } from 'vitest'
import { HOST_IS_LINUX } from '../../tests/support/linux-errno.js'
import { onBothSides, settle, textOf } from './support/both-sides.js'

const FILE = '0123456789'

interface Case {
  readonly label: string
  readonly flags?: string
  readonly run: (handle: any) => unknown
}

const bytes = (length: number): Buffer => Buffer.alloc(length, 46)
const aborted = (): AbortSignal => { const controller = new AbortController(); controller.abort(); return controller.signal }

/** A view as a test compares it: its kind, its length in bytes and its first bytes as text. */
function shown (view: ArrayBufferView | string): unknown {
  if (typeof view === 'string') return { text: view }
  return { type: view.constructor.name, byteLength: view.byteLength, head: textOf(new Uint8Array(view.buffer, view.byteOffset, Math.min(16, view.byteLength))) }
}

/** What `read` and `write` answer: the counts and the buffer. */
function answered (result: { bytesRead?: number, bytesWritten?: number, buffer: ArrayBufferView | string }): unknown {
  return { ...result, buffer: shown(result.buffer) }
}

/** Every case on both sides: the same answer, and the same file afterwards. */
async function holdEqual (cases: readonly Case[]): Promise<void> {
  const files = Object.fromEntries(cases.map((_, index) => [`case-${index}.txt`, FILE]))
  const { node, shim } = await onBothSides(files, async (side) => {
    const outcomes: unknown[] = []
    for (const [index, { flags = 'r+', run }] of cases.entries()) {
      const handle = await side.promises.open(side.path(`case-${index}.txt`), flags)
      const outcome = await settle(async () => await run(handle))
      await handle.close()
      outcomes.push({ outcome, file: await side.read(`case-${index}.txt`) })
    }
    return outcomes
  })
  for (const [index, { label }] of cases.entries()) expect.soft(shim[index], label).toEqual(node[index])
}

/** The arguments are made by a function, so each side gets buffers and iterables of its own. */
const read = (args: () => unknown[]) => async (handle: any): Promise<unknown> => answered(await handle.read(...args()))
const write = (args: () => unknown[]) => async (handle: any): Promise<unknown> => answered(await handle.write(...args()))

describe('FileHandle#read', () => {
  it('takes every form Node takes: no buffer, an options object, a buffer with positions or with options', async () => {
    await holdEqual([
      { label: 'no argument', run: read(() => []) },
      { label: 'undefined', run: read(() => [undefined]) },
      { label: 'null', run: read(() => [null]) },
      { label: 'an empty options object', run: read(() => [{}]) },
      { label: 'options with a buffer and a position', run: read(() => [{ buffer: bytes(3), position: 1 }]) },
      { label: 'options with every field', run: read(() => [{ buffer: bytes(4), offset: 1, length: 2, position: 4 }]) },
      { label: 'a buffer alone', run: read(() => [bytes(4)]) },
      { label: 'a buffer and an offset', run: read(() => [bytes(4), 1]) },
      { label: 'a buffer, an offset and a length', run: read(() => [bytes(4), 1, 2]) },
      { label: 'an offset, a length and a position', run: read(() => [bytes(4), 0, 2, 3]) },
      { label: 'a buffer and a position in options', run: read(() => [bytes(4), { position: 2 }]) },
      { label: 'a buffer and every option', run: read(() => [bytes(4), { offset: 1, length: 2, position: 3 }]) },
      { label: 'a buffer and null options', run: read(() => [bytes(4), null]) },
      { label: 'a buffer and empty options', run: read(() => [bytes(4), {}]) },
      { label: 'a null offset and length with a position', run: read(() => [bytes(4), null, null, 2]) },
      { label: 'an undefined offset and length with a position', run: read(() => [bytes(4), undefined, undefined, 2]) },
      { label: 'a null length in options', run: read(() => [bytes(4), { length: null, position: 3 }]) },
      { label: 'a length of 0', run: read(() => [bytes(4), 0, 0]) },
      { label: 'more arguments than it takes', run: read(() => [bytes(4), 0, 4, 0, 'extra']) }
    ])
  })

  it('reads a view of any kind by its bytes: a Uint16Array, a Float32Array and a DataView', async () => {
    await holdEqual([
      { label: 'a Uint16Array with a length', run: read(() => [new Uint16Array(4), 0, 4, 0]) },
      { label: 'a Uint16Array alone', run: read(() => [new Uint16Array(4)]) },
      { label: 'a DataView with a length', run: read(() => [new DataView(new ArrayBuffer(4)), 0, 4, 0]) },
      { label: 'a DataView alone', run: read(() => [new DataView(new ArrayBuffer(4))]) },
      { label: 'a Float32Array and a position in options', run: read(() => [new Float32Array(2), { position: 1 }]) },
      { label: 'a Uint16Array in the options object', run: read(() => [{ buffer: new Uint16Array(3), position: 2 }]) }
    ])
  })

  it('refuses what Node refuses, in its words, before any byte is read', async () => {
    await holdEqual([
      { label: 'a buffer that is not one in options', run: read(() => [{ buffer: 5 }]) },
      { label: 'options that are not an object', run: read(() => [5]) },
      { label: 'a string for the buffer', run: read(() => ['nope', 0, 1, 0]) },
      { label: 'a length past the buffer', run: read(() => [bytes(4), 0, 10, 0]) },
      { label: 'an offset past the buffer', run: read(() => [bytes(4), 5, 1, 0]) },
      { label: 'a negative offset', run: read(() => [bytes(4), -1]) },
      { label: 'a negative length', run: read(() => [bytes(4), 0, -1]) },
      { label: 'a fractional offset', run: read(() => [bytes(4), 1.5]) },
      { label: 'an offset that is a string', run: read(() => [bytes(4), '1']) },
      { label: 'a negative position', run: read(() => [bytes(4), 0, 4, -5]) },
      { label: 'a fractional position', run: read(() => [bytes(4), 0, 4, 1.5]) },
      { label: 'a position that is a string', run: read(() => [bytes(4), 0, 4, '3']) },
      { label: 'a position that is NaN', run: read(() => [bytes(4), 0, 4, Number.NaN]) },
      { label: 'a position past what a number holds', run: read(() => [bytes(4), 0, 4, 2 ** 53]) },
      { label: 'a length from an empty buffer', run: read(() => [Buffer.alloc(0), 0, 1, 0]) },
      { label: 'a bigint position past the largest', run: read(() => [bytes(4), 0, 4, 2n ** 63n]) }
    ])
  })

  it('reads at the position given, at the cursor for -1, null or a bigint, and nothing past the end', async () => {
    await holdEqual([
      { label: 'a position of -1', run: read(() => [bytes(4), 0, 4, -1]) },
      { label: 'a bigint position', run: read(() => [bytes(4), 0, 4, 3n]) },
      { label: 'a position past the end', run: read(() => [bytes(4), 0, 4, 100]) },
      { label: 'a bigint position past what a number holds', run: read(() => [bytes(4), 0, 4, 2n ** 62n]) },
      { label: 'an empty buffer', run: read(() => [Buffer.alloc(0)]) },
      { label: 'an empty buffer with a length of 0', run: read(() => [Buffer.alloc(0), 0, 0, 0]) },
      {
        label: 'the cursor moves with a read and stays with a positional one',
        run: async (handle) => [
          answered(await handle.read(bytes(3))), answered(await handle.read(bytes(3))), answered(await handle.read({ buffer: bytes(3), position: 0 })),
          answered(await handle.read(bytes(3)))
        ]
      }
    ])
  })

  it('fails on a closed handle before it looks at its arguments', async () => {
    await holdEqual([{ label: 'a closed handle', run: async (handle) => { await handle.close(); return await handle.read('nope') } }])
  })
})

describe('what read and write answer', () => {
  it('is an object with no prototype and the fields Node names, the buffer being the one given', async () => {
    await holdEqual([
      {
        label: 'read',
        run: async (handle) => {
          const given = bytes(2)
          const result = await handle.read(given, 0, 2, 0)
          return [Object.getPrototypeOf(result), Object.keys(result), result.buffer === given]
        }
      },
      {
        label: 'write',
        run: async (handle) => {
          const given = Buffer.from('ab')
          const result = await handle.write(given, 0, 2, 0)
          const text = await handle.write('cd', 4)
          return [Object.getPrototypeOf(result), Object.keys(result), result.buffer === given, Object.getPrototypeOf(text), text.buffer]
        }
      }
    ])
  })
})

describe('FileHandle#write', () => {
  it('writes a string at the cursor or at a position, in the encoding given', async () => {
    await holdEqual([
      { label: 'a string', run: write(() => ['AB']) },
      { label: 'a string and a position', run: write(() => ['AB', 4]) },
      { label: 'a string, a position and hex', run: write(() => ['4142', 2, 'hex']) },
      { label: 'a string, a position and upper-case HEX', run: write(() => ['4142', 2, 'HEX']) },
      { label: 'latin1', run: write(() => ['é', 0, 'latin1']) },
      { label: 'utf16le', run: write(() => ['AB', 0, 'utf16le']) },
      { label: 'base64', run: write(() => ['QUI=', 1, 'base64']) },
      { label: 'a string and a null position', run: write(() => ['AB', null]) },
      { label: 'a string and a position of -1', run: write(() => ['AB', -1]) },
      { label: 'a string and a position that is a string', run: write(() => ['AB', 'x']) },
      { label: 'a string and an options object in the position', run: write(() => ['AB', { position: 1 }]) },
      { label: 'a string and an encoding Node does not know', run: write(() => ['AB', 3, 'bogus']) },
      { label: 'a string and an encoding that is not a string', run: write(() => ['AB', 3, 5]) },
      { label: 'an empty string', run: write(() => ['']) },
      { label: 'a multi-byte string', run: write(() => ['é€', 2]) }
    ])
  })

  it('refuses a hex string of odd length, and what is neither a string nor a view', async () => {
    await holdEqual([
      { label: 'an odd hex string', run: write(() => ['414', 2, 'hex']) },
      { label: 'a number', run: write(() => [5]) },
      { label: 'an object', run: write(() => [{}]) },
      { label: 'null', run: write(() => [null]) },
      { label: 'undefined', run: write(() => [undefined]) },
      { label: 'an array', run: write(() => [[]]) },
      { label: 'a boolean', run: write(() => [true]) }
    ])
  })

  it('writes a buffer from an offset, for a length, at a position, or as an options object', async () => {
    await holdEqual([
      { label: 'a buffer alone', run: write(() => [Buffer.from('XYZ')]) },
      { label: 'a buffer and an offset', run: write(() => [Buffer.from('XYZ'), 1]) },
      { label: 'a buffer, an offset and a length', run: write(() => [Buffer.from('XYZ'), 1, 1]) },
      { label: 'an offset, a length and a position', run: write(() => [Buffer.from('XYZ'), 0, 2, 5]) },
      { label: 'every option', run: write(() => [Buffer.from('XYZ'), { offset: 1, length: 2, position: 3 }]) },
      { label: 'a position in options', run: write(() => [Buffer.from('XYZ'), { position: 6 }]) },
      { label: 'null options', run: write(() => [Buffer.from('XYZ'), null]) },
      { label: 'empty options', run: write(() => [Buffer.from('XYZ'), {}]) },
      { label: 'an undefined offset and length with a position', run: write(() => [Buffer.from('XYZ'), undefined, undefined, 3]) },
      { label: 'a null offset: the options form, so the length is lost', run: write(() => [Buffer.from('XYZ'), null, 2]) },
      { label: 'a position of -1', run: write(() => [Buffer.from('XYZ'), 0, 3, -1]) },
      // Node on Linux writes at the handle's place for a negative position, as the shim does; Node on Windows fails EINVAL.
      ...(HOST_IS_LINUX ? [{ label: 'a negative position', run: write(() => [Buffer.from('XYZ'), 0, 1, -5]) }] : []),
      { label: 'a fractional position', run: write(() => [Buffer.from('XYZ'), 0, 1, 1.5]) },
      { label: 'a position that is a bigint', run: write(() => [Buffer.from('XYZ'), 0, 1, 2n]) },
      { label: 'a position that is a string', run: write(() => [Buffer.from('XYZ'), 0, 1, '2']) },
      { label: 'a length that is not a number', run: write(() => [Buffer.from('XYZ'), 1, 'x']) }
    ])
  })

  it('writes a view of any kind by its bytes, counted in bytes: a Uint16Array, a Float32Array and a DataView', async () => {
    await holdEqual([
      { label: 'a Uint16Array', run: write(() => [new Uint16Array([0x4141, 0x4242])]) },
      { label: 'a Uint16Array from a byte offset', run: write(() => [new Uint16Array([0x4141, 0x4242]), 2, 2]) },
      { label: 'a Uint16Array with options', run: write(() => [new Uint16Array([0x4141, 0x4242]), { offset: 1, length: 3, position: 1 }]) },
      { label: 'a Float32Array', run: write(() => [new Float32Array([1])]) },
      { label: 'a DataView', run: write(() => [new DataView(new Uint8Array([65, 66, 67]).buffer), 1, 2, 4]) },
      { label: 'a view that starts inside its buffer', run: write(() => [new Uint8Array(new Uint8Array([65, 66, 67, 68]).buffer, 1, 2)]) }
    ])
  })

  it('refuses what Node refuses, in its words, before any byte is written', async () => {
    await holdEqual([
      { label: 'an offset past the buffer', run: write(() => [Buffer.from('XYZ'), 5]) },
      { label: 'a length past the buffer', run: write(() => [Buffer.from('XYZ'), 0, 10]) },
      { label: 'a length past what the offset leaves', run: write(() => [Buffer.from('XYZ'), 2, 2]) },
      { label: 'a negative offset', run: write(() => [Buffer.from('XYZ'), -1]) },
      { label: 'a fractional offset', run: write(() => [Buffer.from('XYZ'), 1.5]) },
      { label: 'an offset that is a string', run: write(() => [Buffer.from('XYZ'), '1']) },
      { label: 'a negative length', run: write(() => [Buffer.from('XYZ'), 0, -1]) },
      { label: 'a negative length in options', run: write(() => [Buffer.from('XYZ'), { length: -1 }]) },
      { label: 'an offset past the buffer in options', run: write(() => [Buffer.from('XYZ'), { offset: 9 }]) }
    ])
  })

  it('answers 0 for a view of no bytes without looking at the rest, and counts the bytes it wrote otherwise', async () => {
    await holdEqual([
      { label: 'an empty buffer', run: write(() => [Buffer.alloc(0)]) },
      { label: 'an empty buffer with an offset that would be refused', run: write(() => [Buffer.alloc(0), 99]) },
      { label: 'an empty Uint16Array', run: write(() => [new Uint16Array(0)]) },
      { label: 'a length of 0', run: write(() => [Buffer.from('XYZ'), 1, 0]) },
      {
        label: 'two writes continue one another, and one at a position leaves the cursor',
        run: async (handle) => [
          answered(await handle.write('AB')), answered(await handle.write(Buffer.from('CD'))), answered(await handle.write('ZZ', 8)), answered(await handle.write('EF'))
        ]
      },
      { label: 'a handle opened to append', flags: 'a', run: write(() => ['Z']) }
    ])
  })

  it('fails on a closed handle before it looks at its arguments', async () => {
    await holdEqual([{ label: 'a closed handle', run: async (handle) => { await handle.close(); return await handle.write(5) } }])
  })
})

/** Whatever `writeFile` and `appendFile` take, in one table, since Node's `appendFile` is its `writeFile`. */
function dataCases (call: 'writeFile' | 'appendFile'): Case[] {
  const through = (args: () => unknown[]) => async (handle: any): Promise<unknown> => { await handle[call](...args()); return 'written' }
  function * pieces (): Generator<unknown> { yield 'p'; yield Buffer.from('q'); yield new Uint16Array([0x4141]) }
  async function * asyncPieces (): AsyncGenerator<unknown> { yield 'p'; await Promise.resolve(); yield 'q' }
  return [
    { label: 'a string', run: through(() => ['xyz']) },
    { label: 'a Buffer', run: through(() => [Buffer.from('xyz')]) },
    { label: 'a Uint16Array', run: through(() => [new Uint16Array([0x4141, 0x4242])]) },
    { label: 'a DataView', run: through(() => [new DataView(new Uint8Array([65, 66]).buffer)]) },
    { label: 'an iterable of strings and views', run: through(() => [pieces()]) },
    { label: 'an async iterable', run: through(() => [asyncPieces()]) },
    { label: 'an array of strings', run: through(() => [['p', 'q']]) },
    { label: 'a Set of strings', run: through(() => [new Set(['p', 'q'])]) },
    { label: 'an iterable of strings with an encoding', run: through(() => [['4142', '43'], 'hex']) },
    { label: 'an empty iterable', run: through(() => [[]]) },
    { label: 'an iterable that gives a number', run: through(() => [[5]]) },
    { label: 'an iterable that gives an ArrayBuffer', run: through(() => [[new Uint8Array([65, 66]).buffer]]) },
    { label: 'a number', run: through(() => [5]) },
    { label: 'an object', run: through(() => [{}]) },
    { label: 'null', run: through(() => [null]) },
    { label: 'undefined', run: through(() => [undefined]) },
    { label: 'a boolean', run: through(() => [true]) },
    { label: 'an encoding as a string', run: through(() => ['4142', 'hex']) },
    { label: 'an encoding in options', run: through(() => ['4142', { encoding: 'hex' }]) },
    { label: 'a null encoding', run: through(() => ['xyz', { encoding: null }]) },
    { label: 'an encoding Node does not know', run: through(() => ['xyz', 'bogus']) },
    { label: 'the encoding buffer', run: through(() => ['xyz', 'buffer']) },
    { label: 'options that are a number', run: through(() => ['xyz', 5]) },
    { label: 'a flush that is a string', run: through(() => ['xyz', { flush: 'yes' }]) },
    { label: 'a flush that is true', run: through(() => ['xyz', { flush: true }]) },
    { label: 'a signal that is not one', run: through(() => ['xyz', { signal: {} }]) },
    { label: 'a signal that has aborted', run: through(() => ['xyz', { signal: aborted() }]) },
    { label: 'an iterable and a signal that has aborted', run: through(() => [['p'], { signal: aborted() }]) },
    { label: 'a signal that has not', run: through(() => ['xyz', { signal: new AbortController().signal }]) },
    {
      label: 'a second call continues after the first, and the handle stays open',
      run: async (handle) => { await handle[call]('AB'); await handle[call]('CD'); return handle.fd >= 0 }
    },
    { label: 'a closed handle', run: async (handle) => { await handle.close(); return await handle[call](5) } }
  ]
}

describe('FileHandle#writeFile', () => {
  it('takes the data and the options Node takes: strings, views, iterables, an encoding, a signal', async () => {
    await holdEqual(dataCases('writeFile'))
  })
})

describe('FileHandle#appendFile', () => {
  it('is writeFile, with the same data, options and errors', async () => {
    await holdEqual(dataCases('appendFile'))
  })
})

describe('FileHandle#readFile', () => {
  const readFile = (args: () => unknown[]) => async (handle: any): Promise<unknown> => {
    const result = await handle.readFile(...args())
    return typeof result === 'string' ? result : shown(result)
  }

  it('takes the options Node takes, and fails on an aborted signal before it reads', async () => {
    await holdEqual([
      { label: 'no options', run: readFile(() => []) },
      { label: 'an encoding', run: readFile(() => ['utf8']) },
      { label: 'an encoding in options', run: readFile(() => [{ encoding: 'utf8' }]) },
      { label: 'hex', run: readFile(() => ['hex']) },
      { label: 'a null encoding', run: readFile(() => [{ encoding: null }]) },
      { label: 'null options', run: readFile(() => [null]) },
      { label: 'an encoding Node does not know', run: readFile(() => ['bogus']) },
      { label: 'the encoding buffer', run: readFile(() => ['buffer']) },
      { label: 'the encoding buffer in options', run: readFile(() => [{ encoding: 'buffer' }]) },
      { label: 'options that are a number', run: readFile(() => [5]) },
      { label: 'a signal that is not one', run: readFile(() => [{ signal: {} }]) },
      { label: 'a signal that has aborted', run: readFile(() => [{ signal: aborted() }]) },
      { label: 'a signal that has not', run: readFile(() => [{ encoding: 'utf8', signal: new AbortController().signal }]) },
      { label: 'an aborted signal leaves the position where it was', run: async (handle) => [await settle(async () => await handle.readFile({ signal: aborted() })), await handle.readFile('utf8')] },
      { label: 'a read from the middle', run: async (handle) => [(await handle.read(bytes(4))).bytesRead, await handle.readFile('utf8')] },
      { label: 'a closed handle', run: async (handle) => { await handle.close(); return await handle.readFile('bogus') } }
    ])
  })
})
