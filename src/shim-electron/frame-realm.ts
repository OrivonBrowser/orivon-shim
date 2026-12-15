// What the frame of a later window shares with the tab's realm: the classes of bytes and of errors.
//
// The page of a later window runs in a frame of the tab (`hidden-frame.ts`), with Node's globals and modules of its
// own (`src/shim/bundler/frame-globals.ts`, `runtime.ts`). What the tab's runtime and `orivon` hand it, bytes and
// errors among them, is made in the tab's realm, and each realm has built-in classes of its own: left alone, the
// bytes `orivon` answers are no instance of the frame's `Uint8Array`, and the same holds for an error. So for each
// class of bytes and of errors, two things are done, both in the frame's realm, before the frame's runtime script runs:
// - The frame's name for the class becomes the tab's class. What the frame's script and its modules make with
//   `new Uint8Array()` or `new Error()`, and what they test with `instanceof`, is then the tab's kind.
// - The prototype of the class the frame began with inherits from the tab's. The engine and the frame's own platform
//   go on making their values from that first class, whatever the name holds: an error the engine throws, what
//   `TextEncoder`, `fetch`, `crypto.subtle` or a `FileReader` answer, the bytes of a message. Each is now an
//   instance of the tab's class too.
// Nothing of the tab's realm changes. Its cost: a part (`subarray`, `slice`) of bytes the frame's platform made takes
// the engine's slow path, 1.5 to 3 times as long; bytes the frame's script or a module made, and every value of the
// tab, are as fast as before.

import type { RealmGlobal } from './seams.js'

/** The classes of bytes: a buffer, a view of one, and every typed array. */
export const BYTE_CLASSES = [
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'
] as const

/** `Error` and every class of the language that extends it. */
export const ERROR_CLASSES = [
  'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError', 'SuppressedError'
] as const

type Class = (new (...args: never[]) => unknown) & { readonly prototype: object }

/**
 * Makes each class of bytes and of errors one kind in the two realms, where both have the class (a page that is not
 * cross-origin isolated has no `SharedArrayBuffer`, an older engine no `Float16Array`): the class `frame` began with
 * inherits from `tab`'s, then `frame`'s name for it is `tab`'s class, given by assignment, which keeps the descriptor
 * the frame held its own class by (writable, configurable, not enumerable). A class already shared is left, so a
 * second call does nothing.
 */
export function shareClasses (frame: RealmGlobal, tab: RealmGlobal): void {
  for (const name of [...BYTE_CLASSES, ...ERROR_CLASSES]) {
    const [first, shared] = [frame[name], tab[name]] as [Class | undefined, Class | undefined]
    if (typeof first !== 'function' || typeof shared !== 'function' || first === shared) continue
    Object.setPrototypeOf(first.prototype, shared.prototype)
    frame[name] = shared
  }
}
