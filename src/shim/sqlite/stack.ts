// The engine's C stack, which a callback can run out of. SQLite calls JavaScript (an authorizer, a function, an
// aggregate, a changeset callback), and JavaScript can call back into the engine: each level of that recursion holds a
// few KiB of the engine's C stack (about 2 KiB for a `prepare`). WebAssembly traps at no end of it: the stack is the
// first thing in linear memory after the engine's static data, so past its end the recursion writes over SQLite's own
// state and every later statement of the realm fails. V8's own limit on the JavaScript stack is not reached first,
// so each call that enters the engine asks where the C stack is, and a recursion that is out of room throws what
// Node throws for the same call, `RangeError: Maximum call stack size exceeded`, while the engine is intact.

import type { Sqlite3 } from './engine-types.js'

/**
 * The size of the C stack of the pinned `@sqlite.org/sqlite-wasm` build, 512 KiB. The package's glue is minified and
 * exports neither end of the stack, so the size is measured and pinned: `tests/engine-surface.test.ts` fails when an
 * upgrade moves where the stack starts or where the static data around it ends.
 */
export const C_STACK_BYTES = 512 * 1024

/** What must stay free when a call enters the engine: one `prepare`, or one step of an aggregate, needs several KiB below its entry. */
export const C_STACK_RESERVE = 64 * 1024

/** The lowest stack pointer a call may enter the engine at, for each engine. */
const floors = new WeakMap<Sqlite3, number>()

/** Records where the C stack ends. Called with no call in the engine, which is when the stack pointer is at the stack's top. */
export function recordCStack (sqlite3: Sqlite3): number {
  const top = sqlite3.wasm.exports.emscripten_stack_get_current()
  const floor = top - C_STACK_BYTES + C_STACK_RESERVE
  floors.set(sqlite3, floor)
  return floor
}

/**
 * Throws `RangeError: Maximum call stack size exceeded` when fewer than {@link C_STACK_RESERVE} bytes of the C stack are
 * left. A call that enters the engine again from inside a callback runs this first.
 */
export function checkCStack (sqlite3: Sqlite3): void {
  const floor = floors.get(sqlite3) ?? recordCStack(sqlite3)
  if (sqlite3.wasm.exports.emscripten_stack_get_current() < floor) throw new RangeError('Maximum call stack size exceeded')
}
