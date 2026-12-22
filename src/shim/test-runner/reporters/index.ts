// The `node:test/reporters` module: the five reporters Node ships. `dot`, `junit` and `tap` are async generator
// functions over the event stream; `spec` and `lcov` are Transform classes that may be called without `new`, as
// Node's are.

import { registerBuiltin } from '../../polyfills/cjs-builtins.js'
import dot from './dot.js'
import junit from './junit.js'
import LcovReporter from './lcov.js'
import SpecReporter from './spec.js'
import tap from './tap.js'

interface Fed { write: (event: unknown) => unknown, end: () => unknown, destroy: (error: Error) => unknown }

async function feed (source: AsyncIterable<unknown>, into: Fed): Promise<void> {
  try {
    for await (const event of source) into.write(event)
    into.end()
  } catch (error) {
    into.destroy(error as Error)
  }
}

/** `spec(...)` and `lcov(...)` construct, as Node's wrapper functions do. */
function callable<C extends new (...args: never[]) => object> (Reporter: C, name: string): (...args: ConstructorParameters<C>) => InstanceType<C> {
  const wrapper = function (...args: ConstructorParameters<C>): InstanceType<C> {
    const made = Reflect.construct(Reporter, args) as InstanceType<C>
    // `compose(spec)` calls the reporter with the events as an async generator and reads what it returns. Node's
    // `Duplex.from` takes a stream returned there as the stage itself; this one is fed from the generator instead.
    const source = args[0] as unknown as AsyncIterable<unknown> & { next?: unknown } | undefined
    if (typeof source?.next === 'function' && typeof source[Symbol.asyncIterator] === 'function') void feed(source, made as unknown as Fed)
    return made
  }
  Object.defineProperty(wrapper, 'name', { value: name, configurable: true })
  return wrapper
}

export const spec = callable(SpecReporter, 'value')
export const lcov = callable(LcovReporter, 'value')
export { dot, junit, tap }

/** Node's builtin reporters by the name `--test-reporter` takes, which is how the runner finds the one it was asked for. */
export const builtinReporters: Readonly<Record<string, unknown>> = Object.freeze({ spec: SpecReporter, dot, tap, junit, lcov: LcovReporter })

/** The `node:test/reporters` module object: `dot`, `junit` and `tap` read as getters and `spec` and `lcov` are plain function values, in Node's order. */
const reportersModule: { dot: typeof dot, junit: typeof junit, spec: typeof spec, tap: typeof tap, lcov: typeof lcov } = {} as never
Object.defineProperties(reportersModule, {
  dot: { configurable: true, enumerable: true, get () { return dot } },
  junit: { configurable: true, enumerable: true, get () { return junit } },
  spec: { configurable: true, enumerable: true, value: spec },
  tap: { configurable: true, enumerable: true, get () { return tap } },
  lcov: { configurable: true, enumerable: true, value: lcov }
})

registerBuiltin('node:test/reporters', reportersModule)

export default reportersModule
