// A call through a pointer of another type that no branch of casts-stubs.ts foresaw: a function added to the rewritten
// module says which type a table slot holds, and the host (guest/casts.ts) makes, the first time, a small module that
// converts the arguments and calls that function, and keeps it. No JavaScript stands on the stack while the callee runs,
// so it may block, switch stacks, or unwind as any other.

import { body, BYTES, converted } from './casts-stubs.js'
import type { FunctionType, ValueKind } from './module-info.js'
import { constant, FUNC_TYPE, joined, leb } from './wasm-code.js'

const END = 0x0b
const IF = 0x04
const VOID = 0x40
const GET = 0x20
const TEE = 0x22
const RETURN = 0x0f
const CONST = 0x41

/** `(slot) -> i32`: the number in `types` of the type of the function in table 0 at `slot`, or -1. */
export function typeOfBody (types: ReadonlyArray<{ readonly index: number }>): Uint8Array {
  // One local: the function, as a funcref.
  const code: number[] = [1, 1, 0x70, GET, 0, 0x25, 0, TEE, 1, 0x1a]
  types.forEach((type, number) => {
    code.push(GET, 1, 0xfb, 0x14, ...constant(type.index), IF, VOID, CONST, ...constant(number), RETURN, END)
  })
  code.push(CONST, 0x7f, END)
  return body(code)
}

/** `(slot, wanted) -> i32`: what the host's function in entry 1 of `hookTable` answers, or -1 where it has none. */
export function resolveBody (hookTable: number, hookType: number): Uint8Array {
  return body([0, CONST, 1, 0x25, ...leb(hookTable), 0xd1, IF, VOID, CONST, 0x7f, RETURN, END,
    GET, 0, GET, 1, CONST, 1, 0x11, ...leb(hookType), ...leb(hookTable), END])
}

const vector = (items: ReadonlyArray<readonly number[]>): number[] => [...leb(items.length), ...items.flat()]
const section = (id: number, content: readonly number[]): Uint8Array => joined([[id, ...leb(content.length)], content])
const typeBytes = ({ parameters, results }: FunctionType): number[] => {
  const bytes = (kinds: readonly ValueKind[]): number[] => vector(kinds.map((kind) => [BYTES[kind] as number]))
  return [FUNC_TYPE, ...bytes(parameters), ...bytes(results)]
}

/** A module that imports `env.f` of the type `has` and exports `a` of the type `wants`, which calls it. */
export function adapterModule (wants: FunctionType, has: FunctionType): Uint8Array {
  const code = converted(wants, has, [0x10, 0])
  const made = [0, ...code, END]
  return joined([[0, 97, 115, 109, 1, 0, 0, 0],
    section(1, vector([typeBytes(has), typeBytes(wants)])),
    section(2, vector([[3, 0x65, 0x6e, 0x76, 1, 0x66, 0, 0]])),
    section(3, vector([[1]])),
    section(7, vector([[1, 0x61, 0, 1]])),
    section(10, [1, ...leb(made.length), ...made])])
}
