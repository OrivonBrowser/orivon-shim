// `vm.runInThisContext` and `vm.Script`: code run in the page's own context, as an
// indirect eval runs it, which an app's served CSP admits ('unsafe-eval').

import { refuseShim } from '../errors.js'
import { noContext } from './vm-context.js'

const indirectEval = globalThis.eval

export function runInThisContext (code: string): unknown {
  return indirectEval(String(code))
}

export class Script {
  readonly #code: string

  constructor (code: string) {
    this.#code = String(code)
  }

  runInThisContext (): unknown {
    return runInThisContext(this.#code)
  }

  runInContext (): never { throw noContext('Script.runInContext') }
  runInNewContext (): never { throw noContext('Script.runInNewContext') }
  createCachedData (): never { throw refuseShim('vm.Script.createCachedData', 'not-applicable', 'V8 code caches are not exposed to a page') }
}
