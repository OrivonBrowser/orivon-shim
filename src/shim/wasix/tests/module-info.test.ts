// The reader of a module's bytes, on modules built here byte by byte, and on bytes no compiler would write.

import { describe, expect, it } from 'vitest'
import { MalformedModule, readModuleInfo } from '../module-info.js'

type Bytes = number[]

function u (value: number | bigint): Bytes {
  let left = BigInt(value)
  const out: Bytes = []
  do {
    const byte = Number(left & 0x7fn)
    left >>= 7n
    out.push(left === 0n ? byte : byte | 0x80)
  } while (left !== 0n)
  return out
}
const name = (text: string): Bytes => [...u(new TextEncoder().encode(text).length), ...new TextEncoder().encode(text)]
const vec = (...items: Bytes[]): Bytes => [...u(items.length), ...items.flat()]
const section = (id: number, body: Bytes): Bytes => [id, ...u(body.length), ...body]
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
const wasm = (...sections: Bytes[]): Uint8Array => Uint8Array.from([...HEADER, ...sections.flat()])
const dylink = (...parts: Bytes[]): Bytes => section(0, [...name('dylink.0'), ...parts.flat()])
const part = (kind: number, body: Bytes): Bytes => [kind, ...u(body.length), ...body]

const [I32, I64, F32, F64, V128, FUNCREF, EXTERNREF] = [0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]
const END = 0x0b

describe('a module', () => {
  it('has nothing when it is only a header', () => {
    expect(readModuleInfo(wasm())).toEqual({ types: [], imports: [], exports: [], functions: [], globals: [], dynamic: undefined })
  })

  it('reads the function types', () => {
    const bytes = wasm(section(1, vec(
      [0x60, ...vec(), ...vec()],
      [0x60, ...vec([I32], [I64], [F32], [F64]), ...vec([V128], [FUNCREF], [EXTERNREF], [0x64, 0x00], [0x63, 0x70])]
    )))
    expect(readModuleInfo(bytes).types).toEqual([
      { parameters: [], results: [] },
      { parameters: ['i32', 'i64', 'f32', 'f64'], results: ['v128', 'ref', 'ref', 'ref', 'ref'] }
    ])
  })

  it('reads imports of every kind, and counts them first among functions and globals', () => {
    const bytes = wasm(
      section(1, vec([0x60, ...vec(), ...vec()], [0x60, ...vec([I32]), ...vec()])),
      section(2, vec(
        [...name('env'), ...name('f'), 0x00, ...u(1)],
        [...name('env'), ...name('table'), 0x01, FUNCREF, 0x00, ...u(3)],
        [...name('env'), ...name('bounded'), 0x01, 0x64, 0x70, 0x01, ...u(1), ...u(9)],
        [...name('env'), ...name('memory'), 0x02, 0x00, ...u(1)],
        [...name('env'), ...name('most'), 0x02, 0x01, ...u(1), ...u(2)],
        [...name('env'), ...name('shared'), 0x02, 0x03, ...u(17), ...u(65536)],
        [...name('GOT.mem'), ...name('g'), 0x03, I32, 0x01],
        [...name('env'), ...name('k'), 0x03, I64, 0x00],
        [...name('env'), ...name('exception'), 0x04, 0x00, ...u(1)]
      )),
      section(3, vec(u(0), u(1))),
      section(6, vec([F32, 0x00, 0x43, 0, 0, 0, 0, END]))
    )
    const info = readModuleInfo(bytes)
    expect(info.imports).toEqual([
      { module: 'env', name: 'f', kind: 'function', type: 1 },
      { module: 'env', name: 'table', kind: 'table', limits: { minimum: 3, maximum: undefined, shared: false } },
      { module: 'env', name: 'bounded', kind: 'table', limits: { minimum: 1, maximum: 9, shared: false } },
      { module: 'env', name: 'memory', kind: 'memory', limits: { minimum: 1, maximum: undefined, shared: false } },
      { module: 'env', name: 'most', kind: 'memory', limits: { minimum: 1, maximum: 2, shared: false } },
      { module: 'env', name: 'shared', kind: 'memory', limits: { minimum: 17, maximum: 65536, shared: true } },
      { module: 'GOT.mem', name: 'g', kind: 'global', value: 'i32', mutable: true },
      { module: 'env', name: 'k', kind: 'global', value: 'i64', mutable: false },
      { module: 'env', name: 'exception', kind: 'tag', type: 1 }
    ])
    expect(info.functions).toEqual([1, 0, 1])
    expect(info.globals).toEqual([{ value: 'i32', mutable: true }, { value: 'i64', mutable: false }, { value: 'f32', mutable: false }])
  })

  it('reads a global after every kind of constant expression', () => {
    // Each immediate holds the byte 0x0b, which a reader that does not skip it takes for the end.
    const global = (type: number, ...expression: Bytes): Bytes => [type, 0x01, ...expression, END]
    const bytes = wasm(section(6, vec(
      global(I32, 0x41, 0x0b),
      global(I64, 0x42, 0x8b, 0x8b, 0x0b),
      global(F32, 0x43, END, END, END, END),
      global(F64, 0x44, END, END, END, END, END, END, END, END),
      global(V128, 0xfd, 0x0c, ...new Array<number>(16).fill(END)),
      global(I32, 0x23, 0x0b),
      global(FUNCREF, 0xd0, FUNCREF),
      global(FUNCREF, 0xd2, 0x0b),
      // Extended constants: operators with no immediate.
      global(I32, 0x41, 0x01, 0x41, 0x02, 0x6a, 0x41, 0x03, 0x6c, 0x41, 0x01, 0x6b),
      global(I64, 0x42, 0x01, 0x42, 0x02, 0x7c),
      global(EXTERNREF, 0xd0, EXTERNREF)
    )))
    expect(readModuleInfo(bytes).globals.map((entry) => entry.value))
      .toEqual(['i32', 'i64', 'f32', 'f64', 'v128', 'i32', 'ref', 'ref', 'i32', 'i64', 'ref'])
  })

  it('reads exports of every kind, and skips the sections it does not need', () => {
    const bytes = wasm(
      section(0, [...name('producers'), 1, 2, 3]),
      section(7, vec(
        [...name('_start'), 0x00, ...u(300)],
        [...name('__indirect_function_table'), 0x01, ...u(0)],
        [...name('memory'), 0x02, ...u(0)],
        [...name('__stack_pointer'), 0x03, ...u(1)],
        [...name('t\u00e9'), 0x04, ...u(2)]
      )),
      section(10, [0xff, 0xff])
    )
    expect(readModuleInfo(bytes).exports).toEqual([
      { name: '_start', kind: 'function', index: 300 },
      { name: '__indirect_function_table', kind: 'table', index: 0 },
      { name: 'memory', kind: 'memory', index: 0 },
      { name: '__stack_pointer', kind: 'global', index: 1 },
      { name: 't\u00e9', kind: 'tag', index: 2 }
    ])
  })

  it('reads all five parts of dylink.0, and skips a part it does not know', () => {
    const bytes = wasm(dylink(
      part(1, [...u(70000), ...u(4), ...u(12), ...u(0)]),
      part(2, vec(name('libc.so'), name('libm.so'))),
      part(9, [1, 2, 3]),
      part(3, vec([...name('weak'), ...u(1)], [...name('tls'), ...u(0x100)])),
      part(4, vec([...name('env'), ...name('maybe'), ...u(1)])),
      part(5, vec(name('$ORIGIN/lib')))
    ))
    expect(readModuleInfo(bytes).dynamic).toEqual({
      memorySize: 70000,
      memoryAlignment: 4,
      tableSize: 12,
      tableAlignment: 0,
      needed: ['libc.so', 'libm.so'],
      runtimePath: ['$ORIGIN/lib'],
      exportFlags: { weak: 1, tls: 0x100 },
      importFlags: { 'env.maybe': 1 }
    })
  })

  it('reads numbers above 2^31 as positive', () => {
    const bytes = wasm(
      dylink(part(1, [...u(0x80000000), ...u(0), ...u(0xffffffff), ...u(0)]), part(3, vec([...name('x'), ...u(0x80000001)]))),
      section(2, vec([...name('env'), ...name('memory'), 0x02, 0x05, ...u(2n ** 32n), ...u(2n ** 48n)])),
      section(3, vec(u(0xfffffffe))),
      section(7, vec([...name('f'), 0x00, ...u(0x90000000)]))
    )
    const info = readModuleInfo(bytes)
    expect(info.dynamic).toMatchObject({ memorySize: 0x80000000, tableSize: 0xffffffff, exportFlags: { x: 0x80000001 } })
    expect(info.imports[0]).toMatchObject({ limits: { minimum: 2 ** 32, maximum: 2 ** 48 } })
    expect(info.functions).toEqual([0xfffffffe])
    expect(info.exports[0]?.index).toBe(0x90000000)
  })

  it('is read from a view into a larger buffer', () => {
    const module = wasm(section(7, vec([...name('f'), 0x00, ...u(0)])))
    const around = new Uint8Array(module.length + 10).fill(0xff)
    around.set(module, 5)
    expect(readModuleInfo(around.subarray(5, 5 + module.length)).exports).toEqual([{ name: 'f', kind: 'function', index: 0 }])
  })

  it('agrees with the engine that a module built this way is one', () => {
    const bytes = wasm(
      section(1, vec([0x60, ...vec(), ...vec()])),
      section(2, vec([...name('env'), ...name('memory'), 0x02, 0x03, ...u(1), ...u(2)])),
      section(6, vec([I32, 0x01, 0x41, 0x01, END]))
    )
    expect(WebAssembly.validate(bytes as Uint8Array<ArrayBuffer>)).toBe(true)
    expect(readModuleInfo(bytes).globals).toHaveLength(1)
  })
})

describe('a malformed module', () => {
  const refuses = (bytes: Uint8Array, why?: RegExp): void => {
    expect(() => readModuleInfo(bytes)).toThrow(MalformedModule)
    if (why !== undefined) expect(() => readModuleInfo(bytes)).toThrow(why)
  }
  // 2^32 and 2^32 - 1: more than an array holds, and the most it does.
  const HOSTILE = [u(2n ** 32n), u(0xffffffff)]

  it('is refused without a header', () => {
    refuses(new Uint8Array(0), /not a WebAssembly module/)
    refuses(Uint8Array.from(HEADER.slice(0, 7)), /not a WebAssembly module/)
    refuses(Uint8Array.from([0x23, 0x21, 0x2f, 0x62, 0x69, 0x6e, 0x2f, 0x73, 0x68, 0x0a]), /not a WebAssembly module/)
    refuses(Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x0d, 0x00, 0x01, 0x00]), /not a WebAssembly module/)
  })

  it('is refused when a section runs past the end', () => {
    refuses(Uint8Array.from([...HEADER, 1, 50, 0]), /past the end of the module/)
    refuses(Uint8Array.from([...HEADER, 10, ...u(2n ** 40n)]), /past the end of the module/)
  })

  it('is refused when a section ends before its contents do', () => {
    refuses(wasm(section(1, [2, 0x60, 0, 0])))
    refuses(wasm(section(3, [1, 0x80])))
    refuses(wasm(section(6, vec([I32, 0x00, 0x41, 0x01]))))
    refuses(wasm(section(6, vec([F64, 0x00, 0x44, 1, 2]))))
    refuses(Uint8Array.from([...HEADER, 1]))
  })

  it('is refused on a truncated name', () => {
    refuses(wasm(section(7, [1, 10, 0x61, 0x62])), /name runs past/)
    refuses(wasm(section(2, [1, ...u(2n ** 32n), 0x61])), /name runs past/)
    refuses(wasm(section(0, [8, 0x64])), /name runs past/)
  })

  it('is refused on a number longer than 64 bits', () => {
    refuses(wasm(section(3, [1, ...new Array<number>(10).fill(0x80), 0x00])), /longer than 64 bits/)
  })

  it('is refused on a kind or a type form it does not know', () => {
    refuses(wasm(section(1, vec([0x4e, 0]))), /type form 0x4e/)
    refuses(wasm(section(2, vec([...name('a'), ...name('b'), 0x05, 0]))), /a\.b is of no kind/)
    refuses(wasm(section(7, vec([...name('b'), 0x05, 0]))), /export b is of no kind/)
  })

  it.each(HOSTILE)('refuses a list length no section could hold, at once (%#)', (...count) => {
    const lists: Uint8Array[] = [
      wasm(section(1, count)),
      wasm(section(1, [1, 0x60, ...count])),
      wasm(section(2, count)),
      wasm(section(3, count)),
      wasm(section(6, count)),
      wasm(section(7, count)),
      ...[2, 3, 4, 5].map((kind) => wasm(dylink(part(kind, count))))
    ]
    const started = performance.now()
    for (const bytes of lists) refuses(bytes, /list is longer than its section/)
    expect(performance.now() - started).toBeLessThan(100)
  })

  it('is refused when a part of dylink.0 runs past the section, or past itself', () => {
    refuses(wasm(dylink([2, 40, 0])), /dylink\.0 part runs past/)
    refuses(wasm(dylink([9, ...u(2n ** 32n)])), /dylink\.0 part runs past/)
    // The name is whole in the section and longer than the part that holds it.
    refuses(wasm(dylink([2, 2, 1, 4], [0x6c, 0x69, 0x62, 0x63])), /name runs past/)
    refuses(wasm(dylink([1, 1, 0], [0, 0, 0])), /ends in the middle/)
  })
})
