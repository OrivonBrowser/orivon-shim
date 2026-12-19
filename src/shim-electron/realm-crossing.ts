// What crosses between the tab's realm and the realm of a hidden window's frame, both ways.
//
// In Electron each window is a renderer of its own, and nothing it holds is another window's: what passes between a
// window and main goes through IPC and arrives as the receiver's own values, and `@electron/remote` reaches main's
// objects through stand-ins of the renderer's own. Here the frame of a hidden window has a runtime of its own
// (`runtime.ts`, `joinTab`), and what it reaches of the tab, `orivon` and the tab's `electron`, it reaches through the
// one crossing of the two realms (`crossingOf`). Every value that crosses is the receiver's own:
// - Data is copied into the receiver's classes, as a structured clone copies it: an array, a plain object that holds
//   no function and no getter, a `Map`, a `Set`, a `Date`, a `RegExp`; bytes (an `ArrayBuffer`, a typed array, a
//   `DataView`; a `Buffer` stays a `Buffer` where the receiver has one, as the remote module keeps it); an error, of
//   the receiver's class of the same name, with its message, its stack and its own properties (`code`, `errno`, ...),
//   as the remote module copies one. Each crossing makes a fresh copy, and keeps what a value shares or cycles through
//   within it. A primitive is itself.
// - A promise is the receiver's, settled with what the original settles with, crossed.
// - An `AbortSignal` is a signal of the receiver that is aborted when the original is, with the original's reason
//   crossed, at once if the original already was. A signal is what a browser checks by its class (`instanceof`, the
//   brand of its `aborted`), so a stand-in of one is refused where a signal of the receiver is taken. One original has
//   one such signal, held for as long as the original lives and listening to it once.
// - A `ReadableStream` or a `WritableStream` is a stream of the receiver's, whose chunks cross one by one.
// - A function, and any other object (one that holds a function or a getter, as `orivon` and each of its parts do, an
//   instance of a class, a platform object), is a live stand-in of the receiver's: a proxy whose chain of prototypes
//   ends in the receiver's own classes of the language, so `instanceof Object` holds, and through which a call, a read
//   and a write reach the original, each argument and answer crossing in turn, and an error it throws too. One
//   original has one stand-in, and a stand-in that crosses back is its original, so a listener added through one is
//   removed through it.
// - What a structured clone keeps whole crosses as it is: a `MessagePort`, a `Blob`, a `SharedArrayBuffer`.
// A value already the receiver's crosses as it is. Two realms that are one (a test's plain objects) cross nothing.
// One kind of function is handed its arguments as they are: one that copies them itself, as each send of IPC does
// (`copiesItsArguments`), so a message reaches its copy as the sender's own values and never as stand-ins of them.
//
// What a page can still notice: a stand-in is no platform object of the receiver, so a platform function of the
// receiver that checks its argument's class refuses one (a `Response`, a `Headers`, an event target other than a
// signal); and a copy is a snapshot, so a change made to the original after it crossed is not seen. Proxy targets
// here are never globals: they are defined with `Reflect`.

import type { RealmGlobal } from './seams.js'

export interface Crossing {
  /** `value`, made in the other realm, as this realm holds it. */
  readonly here: (value: unknown) => unknown
  /** `value`, made in this realm, as the other realm holds it. */
  readonly there: (value: unknown) => unknown
  /** As `here`, but an object of the other realm is a stand-in of this realm's, never a copy. */
  readonly standIn: (value: unknown) => unknown
  /**
   * Marks `original`, a function of the other realm, as one that copies its arguments itself: called through its
   * stand-in, it is handed this realm's values as they are, never crossed. What it answers or throws still crosses.
   */
  readonly copiesItsArguments: (original: unknown) => void
}

type Realm = Record<string, any>
type Seen = Map<object, unknown>

/** The classes of the language whose instances and prototypes are each realm's own: the other realm's cross as this one's. */
const INTRINSICS = [
  'Object', 'Function', 'Array', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'RegExp', 'Symbol', 'Boolean', 'Number',
  'String', 'BigInt', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
  'Uint16Array', 'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError', 'SuppressedError',
  'JSON', 'Math', 'Reflect'
] as const
const ERRORS = new Set(['Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError'])
/** What a structured clone keeps whole: the platform object itself crosses. */
const WHOLE = new Set(['[object MessagePort]', '[object Blob]', '[object File]', '[object SharedArrayBuffer]'])

const { getPrototypeOf, ownKeys } = Reflect
const tagOf = (value: object): string => Object.prototype.toString.call(value)
const own = (value: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(value, key)
const isNative = (value: unknown): boolean => typeof value === 'function' && /\{\s*\[native code\]\s*\}$/.test(Function.prototype.toString.call(value))

/** The last object up `value`'s chain of prototypes: some realm's `Object.prototype`, or the object itself where its chain ends at `null`. */
function rootOf (value: object): object {
  let at = value
  for (let up = getPrototypeOf(at); up !== null; up = getPrototypeOf(at)) at = up
  return at
}

/** Data: an object whose prototype is some realm's `Object.prototype`, or `null`, and that holds no function and no getter of its own. */
function isData (value: object): boolean {
  const proto = getPrototypeOf(value)
  if (proto !== null && (getPrototypeOf(proto) !== null || !own(proto, 'hasOwnProperty') || own(value, 'constructor'))) return false
  for (const key of ownKeys(value)) {
    const found = Reflect.getOwnPropertyDescriptor(value, key)
    if (found?.get !== undefined || found?.set !== undefined || typeof found?.value === 'function') return false
  }
  return true
}

/** The name of the language's error class `value` is an instance of, read up its chain: `TypeError` for a class that extends it. */
function errorClassOf (value: object): string {
  for (let at = getPrototypeOf(value); at !== null; at = getPrototypeOf(at)) {
    const made = Object.getOwnPropertyDescriptor(at, 'constructor')?.value as { name?: unknown } | undefined
    if (isNative(made) && typeof made?.name === 'string' && ERRORS.has(made.name)) return made.name
  }
  return 'Error'
}

/** The setter `key` has up `value`'s chain of prototypes, if it has one. */
function setterOf (value: object, key: PropertyKey): ((value: unknown) => void) | undefined {
  for (let at: object | null = value; at !== null; at = getPrototypeOf(at)) {
    const found = Reflect.getOwnPropertyDescriptor(at, key)
    if (found !== undefined) return found.set
  }
  return undefined
}

/** Runs `brand` on `value` and answers whether it did not throw: how a class of the platform tells its own instances. */
function branded (value: object, brand: (value: object) => unknown): boolean {
  try { brand(value); return true } catch { return false }
}
const getterOf = (proto: object | undefined, name: string): ((this: object) => unknown) | undefined => proto === undefined ? undefined : Object.getOwnPropertyDescriptor(proto, name)?.get
const DATE = (value: object): unknown => Date.prototype.getTime.call(value)
const MAP = (value: object): unknown => Map.prototype.has.call(value, undefined)
const SET = (value: object): unknown => Set.prototype.has.call(value, undefined)
const BUFFER_LENGTH = getterOf(ArrayBuffer.prototype, 'byteLength')

/** What one realm holds of the other's: the stand-ins made in it, and the other's classes of the language as its own. */
interface Side {
  /** An original of the other realm to its stand-in in this one. */
  readonly standIns: WeakMap<object, object>
  /** A stand-in in this realm to its original. */
  readonly originals: WeakMap<object, object>
  /** The other realm's class of the language, or its prototype, to this realm's. */
  readonly intrinsics: Map<object, object>
}

const isObject = (value: unknown): value is object => (typeof value === 'object' && value !== null) || typeof value === 'function'

/** One pair of realms and what has crossed between them, both ways. */
class Membrane {
  private readonly sides: readonly [Side, Side] = [
    { standIns: new WeakMap(), originals: new WeakMap(), intrinsics: new Map() },
    { standIns: new WeakMap(), originals: new WeakMap(), intrinsics: new Map() }
  ]

  /** The functions, of either realm, that copy their arguments themselves. */
  readonly copying = new WeakSet<object>()

  constructor (private readonly a: Realm, b: Realm) {
    const pair = (left: unknown, right: unknown): void => {
      if (!isObject(left) || !isObject(right)) return
      this.sides[1].intrinsics.set(left, right)
      this.sides[0].intrinsics.set(right, left)
      const [first, second] = [(left as { prototype?: unknown }).prototype, (right as { prototype?: unknown }).prototype]
      if (typeof left === 'function' && isObject(first) && isObject(second)) pair(first, second)
    }
    for (const name of INTRINSICS) pair(a[name], b[name])
    // The class every typed array extends.
    if (typeof a.Uint8Array === 'function' && typeof b.Uint8Array === 'function') pair(getPrototypeOf(a.Uint8Array), getPrototypeOf(b.Uint8Array))
  }

  private side (realm: Realm): Side {
    return this.sides[realm === this.a ? 0 : 1]
  }

  /** `value`, of `from`'s realm, as `to`'s realm holds it. */
  cross (value: unknown, from: Realm, to: Realm, seen: Seen = new Map(), whole = false): unknown {
    if (!isObject(value)) return value
    const known = this.side(from).originals.get(value) ?? this.side(to).standIns.get(value) ?? seen.get(value)
    if (known !== undefined) return known
    if (rootOf(value) === to.Object.prototype) return value
    const intrinsic = this.side(to).intrinsics.get(value)
    if (intrinsic !== undefined) return intrinsic
    if (typeof value === 'function' || whole) return this.standIn(value, from, to)
    const tag = tagOf(value)
    if (WHOLE.has(tag)) return value
    if (Array.isArray(value)) return this.copyArray(value, from, to, seen)
    if (ArrayBuffer.isView(value)) return this.copyView(value, from, to, seen)
    if (tag === '[object ArrayBuffer]' && BUFFER_LENGTH !== undefined && branded(value, (made) => BUFFER_LENGTH.call(made))) return this.copyBuffer(value as ArrayBuffer, to)
    const signal = tag === '[object AbortSignal]' ? this.signal(value as AbortSignal, from, to) : undefined
    if (signal !== undefined) return signal
    if (tag === '[object Error]') return this.copyError(value, from, to, seen)
    if (tag === '[object DOMException]' && typeof to.DOMException === 'function') return this.copyDomException(value, from, to, seen)
    const promise = tag === '[object Promise]' ? this.promise(value as Promise<unknown>, from, to) : undefined
    if (promise !== undefined) return promise
    if (tag === '[object Date]' && branded(value, DATE)) return new to.Date(DATE(value))
    if (tag === '[object RegExp]') return new to.RegExp((value as RegExp).source, (value as RegExp).flags)
    if (tag === '[object Map]' && branded(value, MAP)) return this.copyMap(value as Map<unknown, unknown>, from, to, seen)
    if (tag === '[object Set]' && branded(value, SET)) return this.copySet(value as Set<unknown>, from, to, seen)
    if (tag === '[object ReadableStream]' && typeof to.ReadableStream === 'function') return this.readable(value as ReadableStream, from, to)
    if (tag === '[object WritableStream]' && typeof to.WritableStream === 'function') return this.writable(value as WritableStream, from, to)
    if (isData(value)) return this.copyObject(value, to, (part) => this.cross(part, from, to, seen), seen)
    return this.standIn(value, from, to)
  }

  private copyObject (value: object, to: Realm, crossed: (part: unknown) => unknown, seen: Seen): object {
    const copy = getPrototypeOf(value) === null ? to.Object.create(null) as object : new to.Object() as object
    seen.set(value, copy)
    for (const key of Object.keys(value)) {
      // orivon:locked-global -- `copy` is a plain object made for the other realm, never a page global; each key is the original's own, and the property is writable, enumerable and configurable
      Reflect.defineProperty(copy, key, { value: crossed(Reflect.get(value, key)), writable: true, enumerable: true, configurable: true })
    }
    return copy
  }

  private copyArray (value: readonly unknown[], from: Realm, to: Realm, seen: Seen): unknown[] {
    const copy = new to.Array() as unknown[]
    seen.set(value, copy)
    for (let at = 0; at < value.length; at++) copy.push(this.cross(value[at], from, to, seen))
    return copy
  }

  private copyBuffer (value: ArrayBuffer, to: Realm): ArrayBuffer {
    const copy = new to.Uint8Array(value.byteLength) as Uint8Array
    copy.set(new to.Uint8Array(value) as Uint8Array)
    return copy.buffer as ArrayBuffer
  }

  private copyView (value: ArrayBufferView, from: Realm, to: Realm, seen: Seen): ArrayBufferView {
    const { buffer, byteOffset, byteLength } = value
    const name = tagOf(value).slice('[object '.length, -1)
    const Kind = (name === 'DataView' ? to.DataView : to[name]) as (new (buffer: ArrayBufferLike, offset?: number, length?: number) => ArrayBufferView) | undefined
    if (Kind === undefined) return this.standIn(value, from, to) as ArrayBufferView
    if (tagOf(buffer) === '[object SharedArrayBuffer]') return new Kind(buffer, byteOffset, name === 'DataView' ? byteLength : (value as Uint8Array).length)
    const bytes = new to.Uint8Array(byteLength) as Uint8Array
    bytes.set(new to.Uint8Array(buffer, byteOffset, byteLength) as Uint8Array)
    const isBuffer = (from.Buffer as { isBuffer?: (value: unknown) => boolean } | undefined)?.isBuffer
    const ToBuffer = to.Buffer as { from?: (buffer: ArrayBufferLike, offset: number, length: number) => ArrayBufferView } | undefined
    const copy = typeof isBuffer === 'function' && isBuffer.call(from.Buffer, value) && typeof ToBuffer?.from === 'function'
      ? ToBuffer.from(bytes.buffer, 0, byteLength)
      : new Kind(bytes.buffer)
    seen.set(value, copy)
    return copy
  }

  private copyError (value: object, from: Realm, to: Realm, seen: Seen): Error {
    const name = errorClassOf(value)
    const Kind = (typeof to[name] === 'function' ? to[name] : to.Error) as new (...args: unknown[]) => Error
    const message = Reflect.get(value, 'message')
    const copy = name === 'AggregateError' ? new Kind([], message) : new Kind(message)
    seen.set(value, copy)
    for (const key of ownKeys(value)) {
      if (typeof key !== 'string') continue
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      const part = descriptor !== undefined && 'value' in descriptor ? descriptor.value : Reflect.get(value, key)
      // orivon:locked-global -- `copy` is an error made for the other realm, never a page global; each key is the original's own, and the property is writable and configurable
      Reflect.defineProperty(copy, key, { value: this.cross(part, from, to, seen), writable: true, enumerable: descriptor?.enumerable === true, configurable: true })
    }
    const given = Reflect.get(value, 'name')
    if (!own(value, 'name') && typeof given === 'string' && given !== copy.name) Reflect.defineProperty(copy, 'name', { value: given, writable: true, enumerable: false, configurable: true })
    return copy
  }

  private copyDomException (value: object, from: Realm, to: Realm, seen: Seen): Error {
    const copy = new to.DOMException(Reflect.get(value, 'message'), Reflect.get(value, 'name')) as Error
    seen.set(value, copy)
    if (own(value, 'stack')) Reflect.defineProperty(copy, 'stack', { value: this.cross(Reflect.get(value, 'stack'), from, to, seen), writable: true, enumerable: false, configurable: true })
    return copy
  }

  private copyMap (value: Map<unknown, unknown>, from: Realm, to: Realm, seen: Seen): Map<unknown, unknown> {
    const copy = new to.Map() as Map<unknown, unknown>
    seen.set(value, copy)
    for (const [key, part] of Map.prototype.entries.call(value)) Map.prototype.set.call(copy, this.cross(key, from, to, seen), this.cross(part, from, to, seen))
    return copy
  }

  private copySet (value: Set<unknown>, from: Realm, to: Realm, seen: Seen): Set<unknown> {
    const copy = new to.Set() as Set<unknown>
    seen.set(value, copy)
    for (const part of Set.prototype.values.call(value)) Set.prototype.add.call(copy, this.cross(part, from, to, seen))
    return copy
  }

  /**
   * A signal of `to`'s that aborts when `original`, a signal of `from`'s, does, its reason crossed; aborted already when
   * `original` is. `undefined` where `original` is not a signal of `from`'s own class (a stand-in made of one) or `to` has no
   * `AbortController`: it crosses as any other object then.
   */
  private signal (original: AbortSignal, from: Realm, to: Realm): AbortSignal | undefined {
    if (typeof from.AbortSignal !== 'function' || typeof to.AbortController !== 'function') return undefined
    let aborted: boolean
    try {
      if (!(original instanceof from.AbortSignal)) return undefined
      aborted = original.aborted
    } catch {
      return undefined
    }
    const controller = new to.AbortController() as AbortController
    this.remember(original, controller.signal, to)
    const abort = (): void => { controller.abort(this.cross(original.reason, from, to)) }
    if (aborted) abort()
    else original.addEventListener('abort', abort, { once: true })
    return controller.signal
  }

  /** A promise of `to`'s that settles as `value` does, with what it settles with crossed; `undefined` where `value` is no promise. */
  private promise (value: Promise<unknown>, from: Realm, to: Realm): Promise<unknown> | undefined {
    let settle: { resolve: (value: unknown) => void, reject: (error: unknown) => void } | undefined
    const made = new to.Promise((resolve: (value: unknown) => void, reject: (error: unknown) => void) => { settle = { resolve, reject } }) as Promise<unknown>
    const deliver = (run: () => unknown, then: 'resolve' | 'reject'): void => {
      try { settle?.[then](run()) } catch (error) { settle?.reject(this.cross(error, from, to)) }
    }
    try {
      Promise.prototype.then.call(value, (done) => { deliver(() => this.cross(done, from, to), 'resolve') }, (error) => { deliver(() => this.cross(error, from, to), 'reject') })
    } catch {
      return undefined
    }
    return made
  }

  /** A stream of `to`'s that reads `original` as its own chunks are asked for, each chunk crossed. */
  private readable (original: ReadableStream, from: Realm, to: Realm): ReadableStream {
    let reader: ReadableStreamDefaultReader | undefined
    const stream = new to.ReadableStream({
      pull: async (controller: ReadableStreamDefaultController) => {
        reader ??= original.getReader()
        try {
          const { done, value } = await reader.read()
          if (done) controller.close()
          else controller.enqueue(this.cross(value, from, to))
        } catch (error) {
          controller.error(this.cross(error, from, to))
        }
      },
      cancel: async (reason: unknown) => { await (reader ?? original).cancel(this.cross(reason, to, from)) }
    }, { highWaterMark: 0 }) as ReadableStream
    this.remember(original, stream, to)
    return stream
  }

  /** A stream of `to`'s that writes each chunk to `original`, crossed. */
  private writable (original: WritableStream, from: Realm, to: Realm): WritableStream {
    let writer: WritableStreamDefaultWriter | undefined
    const opened = (): WritableStreamDefaultWriter => { writer ??= original.getWriter(); return writer }
    const stream = new to.WritableStream({
      write: async (chunk: unknown) => { await opened().write(this.cross(chunk, to, from)) },
      close: async () => { await opened().close() },
      abort: async (reason: unknown) => { await opened().abort(this.cross(reason, to, from)) }
    }) as WritableStream
    this.remember(original, stream, to)
    return stream
  }

  /** Keeps `standIn`, what `to`'s realm holds in the place of `original` (a stand-in, a stream or a signal), as the one of `original`. */
  private remember (original: object, standIn: object, to: Realm): void {
    this.side(to).standIns.set(original, standIn)
    this.side(to).originals.set(standIn, original)
  }

  /** The stand-in of `original`, `from`'s, in `to`'s realm: one per original. */
  standIn (original: object, from: Realm, to: Realm): object {
    const made = this.side(to).standIns.get(original)
    if (made !== undefined) return made
    const into = (value: unknown): unknown => this.cross(value, from, to)
    const back = (value: unknown): unknown => this.cross(value, to, from)
    const guard = <T>(run: () => T): T => {
      try { return run() } catch (error) { throw into(error) }
    }
    const descriptor = (shadow: object, key: PropertyKey): PropertyDescriptor | undefined => {
      const found = Reflect.getOwnPropertyDescriptor(original, key)
      if (found === undefined) return undefined
      const crossed: PropertyDescriptor = 'value' in found
        ? { value: into(found.value), writable: found.writable === true, enumerable: found.enumerable === true, configurable: found.configurable === true }
        : { get: into(found.get) as () => unknown, set: into(found.set) as (value: unknown) => void, enumerable: found.enumerable === true, configurable: found.configurable === true }
      if (found.configurable === true) return crossed
      // A property the original cannot lose is held by the target too, as a proxy must report it.
      // orivon:locked-global -- `shadow` is the stand-in's own proxy target, never a page global; it must hold what the original cannot lose, with the original's attributes
      Reflect.defineProperty(shadow, key, crossed)
      return Reflect.getOwnPropertyDescriptor(shadow, key)
    }
    // A function stand-in is called and constructed as its original is; one with no `prototype` of its own is no constructor.
    const target: object = typeof original !== 'function' ? new to.Object() : own(original, 'prototype') ? function () {} : () => {}
    const proxy: object = new Proxy(target, {
      // A getter or a setter of the original is called on the original, also for an object that inherits from the
      // stand-in: crossing that object would read it through the stand-in again.
      get: (shadow, key) => guard(() => {
        // A property the original cannot change is held by the shadow once it has been described (`descriptor`), and a proxy must answer it again as held.
        const held = Reflect.getOwnPropertyDescriptor(shadow, key)
        if (held !== undefined && held.configurable === false && held.writable === false && 'value' in held) return held.value
        return into(Reflect.get(original, key))
      }),
      set: (_target, key, value, receiver) => guard(() => {
        if (receiver === proxy || setterOf(original, key) !== undefined) return Reflect.set(original, key, back(value))
        // An assignment to an object that inherits from the stand-in makes a property of that object's own, as an ordinary one's does.
        // orivon:locked-global -- `receiver` is an object an app made, inheriting from the stand-in, never a page global; the property is the ordinary writable, enumerable and configurable one an assignment makes
        return Reflect.defineProperty(receiver as object, key, { value, writable: true, enumerable: true, configurable: true })
      }),
      has: (_target, key) => guard(() => Reflect.has(original, key)),
      deleteProperty: (_target, key) => guard(() => Reflect.deleteProperty(original, key)),
      ownKeys: () => guard(() => ownKeys(original)),
      getOwnPropertyDescriptor: (shadow, key) => guard(() => descriptor(shadow, key)),
      defineProperty: (shadow, key, given) => guard(() => {
        const crossed: PropertyDescriptor = { ...given }
        if ('value' in given) crossed.value = back(given.value)
        if ('get' in given) crossed.get = back(given.get) as () => unknown
        if ('set' in given) crossed.set = back(given.set) as (value: unknown) => void
        // orivon:locked-global -- passes the descriptor the app gave to `original` as given, so the stand-in adds no lock of its own and `original` is not made a page global by it
        const defined = Reflect.defineProperty(original, key, crossed)
        // orivon:locked-global -- `shadow` is the stand-in's own proxy target, never a page global; a proxy must hold a property the app made non-configurable, as given
        if (defined && given.configurable === false) Reflect.defineProperty(shadow, key, given)
        return defined
      }),
      getPrototypeOf: () => guard(() => into(getPrototypeOf(original)) as object | null),
      setPrototypeOf: (_target, proto) => guard(() => Reflect.setPrototypeOf(original, back(proto) as object | null)),
      isExtensible: (shadow) => Reflect.isExtensible(shadow),
      preventExtensions: (shadow) => guard(() => {
        if (!Reflect.preventExtensions(original)) return false
        for (const key of ownKeys(original)) descriptor(shadow, key)
        Reflect.setPrototypeOf(shadow, into(getPrototypeOf(original)) as object | null)
        return Reflect.preventExtensions(shadow)
      }),
      apply: (_target, self, args) => guard(() => into(Reflect.apply(original as (...given: unknown[]) => unknown, back(self), this.copying.has(original) ? args : args.map(back)))),
      construct: (_target, args, newTarget) => guard(() => into(Reflect.construct(original as new (...given: unknown[]) => object, args.map(back), newTarget === proxy ? original as () => void : back(newTarget) as () => void)) as object)
    })
    this.remember(original, proxy, to)
    return proxy
  }
}

/** The realm a global stands for: its own classes of the language, and this code's where it has none (a test's plain object). */
function realmOf (global: RealmGlobal): Realm {
  const realm = global as Realm
  return typeof realm.Object === 'function' ? realm : globalThis as unknown as Realm
}

const membranes = new WeakMap<object, WeakMap<object, Membrane>>()

/** The crossing between `here`, a realm's global, and `there`, another's: one per pair of realms, whichever asks first. */
export function crossingOf (here: RealmGlobal, there: RealmGlobal): Crossing {
  const [mine, theirs] = [realmOf(here), realmOf(there)]
  if (mine.Object.prototype === theirs.Object.prototype) return { here: (value) => value, there: (value) => value, standIn: (value) => value, copiesItsArguments: () => {} }
  let membrane = membranes.get(here)?.get(there)
  if (membrane === undefined) {
    membrane = new Membrane(mine, theirs)
    for (const [one, other] of [[here, there], [there, here]] as const) {
      const known = membranes.get(one) ?? new WeakMap<object, Membrane>()
      known.set(other, membrane)
      membranes.set(one, known)
    }
  }
  const pair = membrane
  return {
    here: (value) => pair.cross(value, theirs, mine),
    there: (value) => pair.cross(value, mine, theirs),
    standIn: (value) => pair.cross(value, theirs, mine, new Map(), true),
    copiesItsArguments: (original) => { if (typeof original === 'function') pair.copying.add(original) }
  }
}
