// What `events.getEventListeners` reads for a platform EventTarget, whose listeners a page cannot ask for: this module
// records them as they are added and removed, in a bundle whose code names `getEventListeners` (bundler/named-features.ts).
// Listeners added before it loads are not listed.
//
// The list is Node's: one entry per listener and capture, a `once` listener gone as it runs, one added with a `signal`
// gone when it aborts, each such call also listed on the signal as an `abort` listener, and an `AbortSignal`'s `onabort`
// handler where it was first set, as a function that carries `handler`.

type Listener = ((this: unknown, event: unknown) => void) | { handleEvent: (event: unknown) => void }
interface Entry { readonly listed: unknown, readonly capture: boolean, readonly added: unknown, handler?: boolean }
type Lists = Map<unknown, Entry[]>
type Add = (this: unknown, type: unknown, listener: unknown, options?: unknown) => void

const records = new WeakMap<object, Lists>()
// Whether a platform add is running: one that calls back in (a shim's or Node's own, for a `signal`) is not the program's.
let adding = false
const prototype = EventTarget.prototype as unknown as { addEventListener: Add, removeEventListener: Add }
const addPlatform = prototype.addEventListener
const removePlatform = prototype.removeEventListener

const captureOf = (options: unknown): boolean => typeof options === 'boolean' ? options : Boolean((options as { capture?: unknown } | null | undefined)?.capture)

function listOf (target: object, type: unknown): Entry[] {
  let lists = records.get(target)
  if (lists === undefined) records.set(target, lists = new Map())
  let list = lists.get(type)
  if (list === undefined) lists.set(type, list = [])
  return list
}

function drop (list: Entry[], entry: Entry): void {
  const at = list.indexOf(entry)
  if (at !== -1) list.splice(at, 1)
}

/** The index of the entry `listener` has at `capture`, a handler's own entry aside. */
const find = (list: Entry[], listener: unknown, capture: boolean): number => list.findIndex((entry) => entry.handler !== true && entry.listed === listener && entry.capture === capture)

prototype.addEventListener = function (this: unknown, type: unknown, listener: unknown, options?: unknown): void {
  const target = (this ?? globalThis) as object
  const given = typeof options === 'object' && options !== null ? options as { once?: unknown, signal?: AbortSignal } : {}
  if (adding || (typeof listener !== 'function' && (typeof listener !== 'object' || listener === null))) return addPlatform.call(target, type, listener, options)
  const capture = captureOf(options)
  const once = Boolean(given.once)
  const signal = given.signal
  const key = String(type)
  const list = listOf(target, key)
  const known = list[find(list, listener, capture)]
  // A second listener of the same function and phase is the first one still: the platform ignores it, so its wrapper is reused.
  let added: unknown = known?.added ?? listener
  let entry: Entry | undefined
  if (known === undefined && once) {
    added = function (this: unknown, event: unknown): void {
      if (entry !== undefined) drop(list, entry)
      const called = listener as Listener
      if (typeof called === 'function') called.call(this, event)
      else called.handleEvent.call(called, event)
    }
  }
  adding = true
  try { addPlatform.call(target, type, added, options) } finally { adding = false }
  if (signal?.aborted === true) return
  if (known === undefined) list.push(entry = { listed: listener, capture, added })
  if (signal !== undefined) {
    const kept = entry ?? known!
    const removal = (): void => { drop(list, kept); drop(listOf(signal, 'abort'), aborted) }
    const aborted: Entry = { listed: removal, capture: false, added: removal }
    listOf(signal, 'abort').push(aborted)
    adding = true
    try { addPlatform.call(signal, 'abort', removal, { once: true }) } finally { adding = false }
  }
}

prototype.removeEventListener = function (this: unknown, type: unknown, listener: unknown, options?: unknown): void {
  const target = (this ?? globalThis) as object
  const list = records.get(target)?.get(String(type))
  const at = list === undefined ? -1 : find(list, listener, captureOf(options))
  if (list === undefined || at === -1) return removePlatform.call(target, type, listener, options)
  const [entry] = list.splice(at, 1)
  removePlatform.call(target, type, entry!.added, options)
}

const signalPrototype = typeof AbortSignal === 'function' ? AbortSignal.prototype : undefined
const onAbort = signalPrototype === undefined ? undefined : Object.getOwnPropertyDescriptor(signalPrototype, 'onabort')
if (signalPrototype !== undefined && onAbort?.set !== undefined) {
  const set = onAbort.set
  Object.defineProperty(signalPrototype, 'onabort', {
    ...onAbort,
    set (this: object, value: unknown) {
      const was = adding
      adding = true
      try { set.call(this, value) } finally { adding = was }
      const list = listOf(this, 'abort')
      let entry = list.find((each) => each.handler === true)
      if (entry === undefined) {
        if (typeof value !== 'function') return
        const eventHandler = function (): void {}
        Object.defineProperty(eventHandler, 'name', { value: 'eventHandler' })
        list.push(entry = { listed: eventHandler, capture: false, added: eventHandler, handler: true })
      }
      ;(entry.listed as { handler?: unknown }).handler = typeof value === 'function' ? value : undefined
    }
  })
}

;(globalThis as unknown as Record<symbol, unknown>)[Symbol.for('orivon.events.listeners')] = (target: object, type: unknown): unknown[] =>
  records.get(target)?.get(type)?.map((entry) => entry.listed) ?? []
