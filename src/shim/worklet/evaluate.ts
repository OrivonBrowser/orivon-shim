// A worklet module's text run where there is no loading it: in the worklet's own scope, by its `eval`. `eval` takes no module, so
// a text that uses a module's own words (`import.meta`, `export`, a top-level `await`) is rewritten first, as the shim's loader
// rewrites one (`../polyfills/module-esm-transform.ts`).

import { transformModule } from '../polyfills/module-esm-transform.js'

/** Words only a module has; a text with none is a function's body as it is written. */
const MODULE_WORDS = /\b(?:import|export|await)\b/

/**
 * What runs `text`, the module the app knows at `address`, made with `evaluate`, the scope's indirect `eval`. Throws for a text that
 * is no module, or that imports: what `addModule` rejects for. What the module throws as it runs is the runner's to throw, for a
 * browser takes such a module and reports the error.
 */
export function compileModule (text: string, address: string, evaluate: (code: string) => unknown): () => Promise<void> {
  const named = `\n//# sourceURL=${address}`
  if (!MODULE_WORDS.test(text)) {
    const body = evaluate(`(function () {'use strict';${text}\n})${named}`) as () => void
    return async () => { body.call(undefined) }
  }
  const module = transformModule(text)
  const [first] = module.requests
  if (first !== undefined) throw new TypeError(`it imports ${JSON.stringify(first.specifier)}, and a worklet module made from text can import nothing here: put it in a file of the site`)
  const factory = evaluate(`${module.code}${named}`) as (scope: object) => Generator | AsyncGenerator
  return async () => {
    const running = factory({
      deps: [],
      exports: () => {},
      meta: { url: address },
      import: async () => { throw new TypeError('import() is disallowed on AudioWorkletGlobalScope.') }
    })
    await running.next()
    await running.next()
  }
}
