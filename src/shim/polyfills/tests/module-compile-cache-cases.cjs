// The calls module-compile-cache.test.ts makes on `module`, one function each, run by the shim's own `module` and by Node's
// (module-compile-cache-node.cjs). A case's name is the text of its function body, so the list is the one place a call is written.

const CASES = [
  ({ enableCompileCache }) => enableCompileCache(),
  ({ enableCompileCache }) => enableCompileCache(undefined),
  ({ enableCompileCache }) => enableCompileCache('/tmp/somewhere'),
  ({ enableCompileCache }) => enableCompileCache(''),
  ({ enableCompileCache }) => enableCompileCache(1),
  ({ enableCompileCache }) => enableCompileCache(null),
  ({ enableCompileCache }) => enableCompileCache({}),
  ({ enableCompileCache }) => enableCompileCache(true),
  ({ enableCompileCache }) => enableCompileCache(new String('x')),
  ({ enableCompileCache }) => enableCompileCache(Symbol('x')),
  ({ enableCompileCache }) => enableCompileCache(undefined, 5),
  ({ getCompileCacheDir }) => getCompileCacheDir(),
  ({ getCompileCacheDir }) => getCompileCacheDir(5),
  ({ flushCompileCache }) => flushCompileCache(),
  ({ flushCompileCache }) => flushCompileCache(true),
  ({ flushCompileCache }) => flushCompileCache(false),
  ({ flushCompileCache }) => flushCompileCache(undefined),
  ({ flushCompileCache }) => flushCompileCache(null),
  ({ flushCompileCache }) => flushCompileCache(0),
  ({ flushCompileCache }) => flushCompileCache(1),
  ({ flushCompileCache }) => flushCompileCache('x'),
  ({ flushCompileCache }) => flushCompileCache({}),
  ({ flushCompileCache }) => flushCompileCache(true, 5)
]

/** The text of a case: what its function returns, as written. */
const nameOf = (fn) => fn.toString().replace(/^[^=]*=> /, '')

/** What each case answered, keyed by its text: the value or the error it threw, with the shape of each. */
function run (target) {
  const out = {}
  for (const fn of CASES) {
    const code = nameOf(fn)
    try {
      const value = fn(target)
      out[code] = { returned: value === undefined ? 'undefined' : value }
      if (typeof value === 'object' && value !== null) out[code].keys = Object.keys(value)
    } catch (error) {
      out[code] = { threw: [error.name, error.code, error.message, String(error)], own: Object.getOwnPropertyNames(error), enumerableCode: Object.getOwnPropertyDescriptor(error, 'code')?.enumerable }
    }
  }
  return out
}

/** The own properties of an object, each with its descriptor, keyed by the key's text. */
const descriptors = (o) => Object.fromEntries(Reflect.ownKeys(o).map((k) => [String(k), Object.getOwnPropertyDescriptor(o, k)]))

/** What `constants` is: its value, prototypes, frozenness, keys and property descriptors, and those of its `compileCacheStatus`. */
function constantsOf (constants) {
  const status = constants.compileCacheStatus
  return {
    value: constants,
    proto: [Object.getPrototypeOf(constants), Object.getPrototypeOf(status)],
    frozen: [Object.isFrozen(constants), Object.isFrozen(status)],
    keys: [Reflect.ownKeys(constants), Reflect.ownKeys(status)],
    descriptors: [descriptors(constants), descriptors(status)]
  }
}

module.exports = { run, constantsOf }
