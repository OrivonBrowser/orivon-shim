// What a module of the page tells `process`. globals.ts builds the page's `process` in a function that may import nothing, so a
// member that needs a module (the stdio streams need `stream`, `process._rawDebug` needs `util.format`) reads a registered
// slot on the global object, and the module fills it as it loads. A realm that never loads the module leaves the slot empty
// and the member answers with what it has without it.

const STREAM_SLOT = Symbol.for('orivon.process.stream')
const STREAM_UPGRADE_SLOT = Symbol.for('orivon.process.stream.upgrade')
const UTIL_SLOT = Symbol.for('orivon.process.util')

type Slots = Record<symbol, unknown>

/**
 * The classes the page's `process.stdout`, `stderr` and `stdin` are built from. A stand-in a program already holds becomes
 * a stream of these classes at once; one made later is a stream when first read.
 */
export function registerStreamClasses (classes: { readonly Writable: unknown, readonly Readable: unknown }): void {
  const slots = globalThis as unknown as Slots
  slots[STREAM_SLOT] = classes
  const upgrade = slots[STREAM_UPGRADE_SLOT]
  if (typeof upgrade === 'function') upgrade()
}

/** The `format` that `process._rawDebug` writes its arguments through. */
export function registerFormat (format: unknown): void {
  ;(globalThis as unknown as Slots)[UTIL_SLOT] = { format }
}

/** The page's `util.format`, when its `util` module has loaded: what `process._rawDebug` and a message that names a value in Node's own `%s` way read. */
export function registeredFormat (): ((...args: unknown[]) => string) | undefined {
  const util = (globalThis as unknown as Slots)[UTIL_SLOT] as { format?: unknown } | undefined
  return typeof util?.format === 'function' ? util.format as (...args: unknown[]) => string : undefined
}
