// The `node:test/reporters` module: the five reporters Node ships. `dot`, `junit` and `tap` are async generator
// functions over the event stream; `spec` and `lcov` are Transform classes that may be called without `new`, as
// Node's are.

import dot from './dot.js'
import junit from './junit.js'
import LcovReporter from './lcov.js'
import SpecReporter from './spec.js'
import tap from './tap.js'

/** `spec(...)` and `lcov(...)` construct, as Node's wrapper functions do. */
function callable<C extends new (...args: never[]) => object> (Reporter: C, name: string): (...args: ConstructorParameters<C>) => InstanceType<C> {
  const wrapper = function (...args: ConstructorParameters<C>): InstanceType<C> {
    return Reflect.construct(Reporter, args) as InstanceType<C>
  }
  Object.defineProperty(wrapper, 'name', { value: name, configurable: true })
  return wrapper
}

export const spec = callable(SpecReporter, 'value')
export const lcov = callable(LcovReporter, 'value')
export { dot, junit, tap }

/** Node's builtin reporters by the name `--test-reporter` takes, which is how the runner finds the one it was asked for. */
export const builtinReporters: Readonly<Record<string, unknown>> = Object.freeze({ spec: SpecReporter, dot, tap, junit, lcov: LcovReporter })
