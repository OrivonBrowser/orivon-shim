// What the frame of a later window takes from the tab's realm.
//
// The page of a later window runs in a frame of the tab (`hidden-frame.ts`), and its scripts were built as the tab's
// were: for Node. A frame is a realm of its own, and the browser gives Node's globals to a tab's top frame alone, so
// the boot of a frame calls `joinTabRealm` before it does anything else there, and no script of the page has run by
// then.
//
// Node's globals. Of the names a Node program finds on its global object, a browser's window has every one but
// five. Four of them are the tab's own values here, held as the tab holds them: `process`, `Buffer`, `setImmediate`
// and `clearImmediate`. So the hidden page and the tab share one `process`, a `Buffer` in either is the other's, and
// a callback given to `setImmediate` in the frame runs in a task of the tab, where an error it throws is reported.
// The fifth, `global`, is the frame's own window. Every other name is the frame's own, as the browser made it:
// `fetch`, `crypto`, `TextEncoder`, the timers. `require` is no global of Node: the boot installs the runtime's for
// a page whose scripts call it (`require.ts`).
//
// Bytes and errors. Every module the frame's `require` answers is the tab's (`runtime.ts`), and each realm has
// built-in classes of its own: left alone, the bytes `crypto.randomBytes` makes are no instance of the frame's
// `Uint8Array`, the frame's `new Uint8Array()` is none of the tab's, and the same holds for an error. So for each
// class of bytes and of errors, two things are done, both in the frame's realm:
// - The frame's name for the class becomes the tab's class. What the frame's script makes with `new Uint8Array()` or
//   `new Error()`, and what it tests with `instanceof`, is then the tab's kind.
// - The prototype of the class the frame began with inherits from the tab's. The engine and the frame's own platform
//   go on making their values from that first class, whatever the name holds: an error the engine throws, what
//   `TextEncoder`, `fetch`, `crypto.subtle` or a `FileReader` answer, the bytes of a message. Each is now an
//   instance of the tab's class too, in the frame's script and in a module of the tab.
// Nothing of the tab's realm changes.
//
// Why this way and not another, as measured in a same-origin frame of Chromium 151 over the package's own modules:
// - The names alone (the frame's `Uint8Array` is the tab's, and nothing more) leave what the frame's own platform
//   makes of the other kind: a WebSocket message, a `fetch` or `Blob` body, `crypto.subtle`'s digest and a
//   `WebAssembly.Memory` fail `instanceof ArrayBuffer` in the frame, `TextEncoder`'s bytes and a message's bytes fail
//   `instanceof Uint8Array`, and a stream of the tab refuses them. Pointing the error names at the tab's too makes an
//   error the engine throws in the frame (`null.x`, `JSON.parse`) fail `instanceof TypeError` and `SyntaxError`.
// - Modules of the frame's own (a second set of Node's modules evaluated in the frame, only `electron` and `orivon`
//   shared) make the frame's own values one kind, and what crosses the two realms is then not: the bytes and the
//   errors `orivon` answers, what main hands the frame through `electron`, and the bytes the frame hands main. Each
//   hidden window would also load and hold a second copy of every module it requires.
// - Joining, as here, holds every one of those. Its cost: a part (`subarray`, `slice`) of bytes the frame's platform
//   made takes the engine's slow path, 1.5 to 3 times as long; bytes the frame's script or a module made, and every
//   value of the tab, are as fast as before.
//
// What a hidden page can still notice:
// - Every other value is its realm's own, a literal always: an array, a plain object, a promise, a function, a
//   `Date`, a `Map`. One that a module returns is no instance of the frame's class, and one the frame hands a module
//   is none of the tab's, so such a value is told by what it is (`Array.isArray`, `typeof`), never by `instanceof`.
// - A value the engine or the platform made names the frame's first class as its `constructor`, not the class the
//   name holds. Pointing `constructor` at the tab's class too would end the engine's short path for parts of typed
//   arrays (`subarray`, `slice`) in the tab as well: measured, 1.5 to 3 times as long there.
// - Bytes and errors inherit from the tab's `Object.prototype`, so none is an instance of the frame's `Object`.
// - A change the page makes through one of these names (`Uint8Array.prototype`, `Error.stackTraceLimit`) is a
//   change of the tab's class.

import type { RealmGlobal } from './seams.js'

/** The globals of Node a browser gives a window no value for, bar `global`: a frame takes each from its tab. */
export const NODE_GLOBALS = ['process', 'Buffer', 'setImmediate', 'clearImmediate'] as const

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
 * Gives `frame` each of Node's globals `tab` holds and `frame` does not, as the tab holds it, and an app may replace
 * any of them: `Buffer` under Node's own descriptor (not enumerable), the others as plain properties. Where the tab
 * has `global`, the frame's is the frame itself.
 */
function giveNodeGlobals (frame: RealmGlobal, tab: RealmGlobal): void {
  // Written through the index signature: `RealmGlobal` types `setImmediate` as the boot reads it, read-only.
  const names: Record<string, unknown> = frame
  for (const name of NODE_GLOBALS) {
    const value = tab[name]
    if (value === undefined || names[name] !== undefined) continue
    if (name === 'Buffer') Object.defineProperty(frame, 'Buffer', { value, writable: true, configurable: true, enumerable: false })
    else names[name] = value
  }
  if (tab.global !== undefined && frame.global === undefined) frame.global = frame
}

/**
 * Makes each class of bytes and of errors one kind in the two realms, where both have the class (a page that is not
 * cross-origin isolated has no `SharedArrayBuffer`, an older engine no `Float16Array`): the class `frame` began with
 * inherits from `tab`'s, then `frame`'s name for it is `tab`'s class, given by assignment, which keeps the descriptor
 * the frame held its own class by (writable, configurable, not enumerable). A class already shared is left, so a
 * second call does nothing.
 */
function shareClasses (frame: RealmGlobal, tab: RealmGlobal): void {
  for (const name of [...BYTE_CLASSES, ...ERROR_CLASSES]) {
    const [first, shared] = [frame[name], tab[name]] as [Class | undefined, Class | undefined]
    if (typeof first !== 'function' || typeof shared !== 'function' || first === shared) continue
    Object.setPrototypeOf(first.prototype, shared.prototype)
    frame[name] = shared
  }
}

/**
 * Makes `frame`, the realm of a hidden window's page, one a script built for Node runs in, from `tab`, the realm of
 * the tab the frame is in. Called once per frame, before any script of its page.
 */
export function joinTabRealm (frame: RealmGlobal, tab: RealmGlobal): void {
  giveNodeGlobals(frame, tab)
  shareClasses(frame, tab)
}
