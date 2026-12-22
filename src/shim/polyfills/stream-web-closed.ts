// What `finished`, `eos` and `stream.promises.finished` read of a web stream: `[Symbol.for('nodejs.webstream.isClosedPromise')]`,
// a promise Node's web streams carry and a page's do not. A page's stream says it closed only to its reader or writer, so
// the first read of the property watches the ones taken from then on (and what the stream already is, if it is unlocked).
// A stream locked before that, or consumed by the platform itself (`new Response(stream).text()`), is not seen.

const IS_CLOSED = Symbol.for('nodejs.webstream.isClosedPromise')

interface Deferred { promise: Promise<void>, resolve: () => void, reject: (reason: unknown) => void }
type Method = (...args: any[]) => any

const released = new WeakSet<object>()

function wrap (object: any, name: PropertyKey, make: (original: Method) => Method): void {
  const original = object[name] as Method | undefined
  if (typeof original !== 'function') return
  // orivon:locked-global -- a method of one stream, reader or iterator, or of a stream class's prototype; writable and configurable
  Object.defineProperty(object, name, { value: make(original.bind(object)), writable: true, configurable: true })
}

/** A reader or a writer: its `closed` is the stream's end, unless it is let go first. */
function watchHolder (holder: any, done: Deferred): any {
  holder.closed.then(done.resolve, (reason: unknown) => { if (!released.has(holder)) done.reject(reason) })
  wrap(holder, 'releaseLock', (original) => () => { released.add(holder); original() })
  return holder
}

/** What an unlocked stream already is: closed or errored. A reader taken and let go at once says so. */
function peek (stream: any, take: 'getReader' | 'getWriter', done: Deferred): void {
  if (stream.locked === true) return
  const holder = stream[take]()
  const closed = holder.closed as Promise<void>
  let open = false
  holder.releaseLock()
  closed.then(done.resolve, (reason: unknown) => { open = reason instanceof TypeError && /releas/i.test(reason.message); if (!open) done.reject(reason) })
}

function watchReadable (stream: any, done: Deferred): void {
  peek(stream, 'getReader', done)
  wrap(stream, 'getReader', (original) => (...args) => watchHolder(original(...args), done))
  wrap(stream, 'cancel', (original) => async (reason) => { await original(reason); done.resolve() })
  wrap(stream, 'pipeTo', (original) => async (...args) => {
    try { await original(...args) } catch (error) { done.reject(error); throw error }
    done.resolve()
  })
  wrap(stream, 'pipeThrough', () => (pair: { writable: unknown, readable: unknown }, options?: unknown) => {
    ;(stream.pipeTo as Method)(pair.writable, options).catch(() => {})
    return pair.readable
  })
  wrap(stream, 'tee', (original) => () => {
    const branches = original() as any[]
    for (const branch of branches) (branch[IS_CLOSED] as Deferred | undefined)?.promise.then(done.resolve, done.reject)
    return branches
  })
  for (const name of ['values', Symbol.asyncIterator]) {
    wrap(stream, name, (original) => (...args) => {
      const iterator = original(...args)
      wrap(iterator, 'next', (next) => async () => {
        try {
          const result = await next()
          if (result.done === true) done.resolve()
          return result
        } catch (error) { done.reject(error); throw error }
      })
      wrap(iterator, 'return', (back) => async (value) => { const result = await back(value); done.resolve(); return result })
      return iterator
    })
  }
}

function watchWritable (stream: any, done: Deferred): void {
  peek(stream, 'getWriter', done)
  wrap(stream, 'getWriter', (original) => () => watchHolder(original(), done))
  wrap(stream, 'close', (original) => async () => { await original(); done.resolve() })
  wrap(stream, 'abort', (original) => async (reason) => { await original(reason); done.reject(reason) })
}

function define (type: { prototype: object } | undefined, watch: (stream: any, done: Deferred) => void): void {
  // Node's assign it in the constructor, so one instance is asked, not the prototype.
  if (type === undefined || IS_CLOSED in new (type as unknown as new () => object)()) return
  const seen = new WeakMap<object, Deferred>()
  // orivon:locked-global -- a mark on a stream class's prototype, under the shim's own symbol; configurable
  Object.defineProperty(type.prototype, IS_CLOSED, {
    configurable: true,
    // orivon:locked-global -- a mark on one stream, under the shim's own symbol; writable and configurable
    set (this: object, value: unknown) { Object.defineProperty(this, IS_CLOSED, { value, writable: true, configurable: true }) },
    get (this: object): Deferred {
      let done = seen.get(this)
      if (done === undefined) {
        const created = {} as Deferred
        created.promise = new Promise<void>((resolve, reject) => { created.resolve = resolve; created.reject = reject })
        // A rejection nobody asked about is not an unhandled one.
        created.promise.catch(() => {})
        seen.set(this, created)
        watch(this, created)
        done = created
      }
      return done
    }
  })
}

/** Gives the page's two web stream classes the property, where they have none of their own. */
export function installClosedPromise (readable = globalThis.ReadableStream, writable = globalThis.WritableStream): void {
  define(readable, watchReadable)
  define(writable, watchWritable)
}
