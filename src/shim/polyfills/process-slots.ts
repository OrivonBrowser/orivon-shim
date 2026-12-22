// What a module of the page tells the globals. globals.ts builds the page's `process` and timer functions in a function that may
// import nothing, so a member that needs a module (the stdio streams need `stream`, `process._rawDebug` needs `util.format`, the
// timer functions' `util.promisify.custom` needs `timers/promises`) reads a registered slot on the global object, and the module
// fills it as it loads. A realm that never loads the module leaves the slot empty and the member answers with what it has without it.

const STREAM_SLOT = Symbol.for('orivon.process.stream')
const STREAM_UPGRADE_SLOT = Symbol.for('orivon.process.stream.upgrade')
const UTIL_SLOT = Symbol.for('orivon.process.util')
const PARSE_ENV_SLOT = Symbol.for('orivon.process.parseEnv')
const PARTS_SLOT = Symbol.for('orivon.process.parts')
const TIMERS_PROMISES_SLOT = Symbol.for('orivon.timers.promises')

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

/** The parser of `util.parseEnv`, which `process.loadEnvFile` parses the file it has read with. */
export function registerParseEnv (parse: unknown): void {
  ;(globalThis as unknown as Slots)[PARSE_ENV_SLOT] = parse
}

/**
 * The `setTimeout` and `setImmediate` of `timers/promises`, which the page's `setTimeout` and `setImmediate` hand to
 * `util.promisify` under its custom symbol, as Node's do (globals.ts reads them back from this slot).
 */
export function registerTimersPromises (promises: { readonly setTimeout: unknown, readonly setImmediate: unknown }): void {
  ;(globalThis as unknown as Slots)[TIMERS_PROMISES_SLOT] = promises
}

/**
 * What `process.binding` answers from. A module that holds data a binding of Node's has hands it over as it loads, under the
 * id the binding reads: `util.types` the predicates, `os` its functions and `constants`, `constants.fs`, `constants.crypto` and
 * `constants.zlib` the tables of those modules. The parts are one object on the global under `Symbol.for('orivon.process.parts')`,
 * which `fs/fs.ts` also writes, as that folder imports nothing of this one. A bundle holds the parts of the modules it holds and
 * no others, so a binding answers what the bundle has and adds nothing to a bundle that does not use it.
 */
export function registerPart (id: string, part: unknown): void {
  const slots = globalThis as unknown as Slots
  const parts = (slots[PARTS_SLOT] ??= Object.create(null)) as Record<string, unknown>
  parts[id] = part
}

/** The page's `util.format`, when its `util` module has loaded: what `process._rawDebug` and a message that names a value in Node's own `%s` way read. */
export function registeredFormat (): ((...args: unknown[]) => string) | undefined {
  const util = (globalThis as unknown as Slots)[UTIL_SLOT] as { format?: unknown } | undefined
  return typeof util?.format === 'function' ? util.format as (...args: unknown[]) => string : undefined
}
