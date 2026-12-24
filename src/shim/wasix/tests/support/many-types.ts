// A module of `count` function types, each with a function of it in the table and a call through a pointer of it.

const leb = (value: number): number[] => value < 0x80 ? [value] : [(value & 0x7f) | 0x80, ...leb(value >>> 7)]
const section = (id: number, body: number[]): number[] => [id, ...leb(body.length), ...body]
const vector = (items: number[][]): number[] => [...leb(items.length), ...items.flat()]

const KINDS = [0x7f, 0x7e, 0x7d, 0x7c]
const ZERO = [[0x41, 0], [0x42, 0], [0x43, 0, 0, 0, 0], [0x44, 0, 0, 0, 0, 0, 0, 0, 0]]

export function manyTypes (count: number): Uint8Array {
  // Type n takes five parameters, spelled by n in base 4.
  const shapes = Array.from({ length: count }, (_, n) => [0, 1, 2, 3, 4].map((at) => (n >> (2 * at)) & 3))
  const types = [...shapes.map((shape) => [0x60, 5, ...shape.map((kind) => KINDS[kind] as number), 0]), [0x60, 0, 0]]
  const functions = [...shapes.map((_, n) => leb(n)), leb(count)]
  const call = (shape: number[], n: number): number[] => [...shape.flatMap((kind) => ZERO[kind] as number[]), 0x41, 0, 0x11, ...leb(n), 0]
  const code = [...shapes.map(() => [2, 0, 0x0b]), ((body) => [...leb(body.length), ...body])([0, ...shapes.flatMap(call), 0x0b])]
  return new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0,
    ...section(1, vector(types)),
    ...section(3, vector(functions)),
    ...section(4, [1, 0x70, 0, ...leb(count)]),
    ...section(9, [1, 0, 0x41, 0, 0x0b, ...vector(shapes.map((_, n) => leb(n)))]),
    ...section(10, vector(code))
  ])
}
