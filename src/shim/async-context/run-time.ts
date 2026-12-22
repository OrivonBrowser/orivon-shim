// The transform for text that no build reads: what `require`, `import()` and `vm` run at run time. A file that holds no
// `async`, `await` or `new Promise` is not parsed. Where the text cannot be read, it runs as written: it loses the
// store across an `await` and never takes another's, as every callback that no transform saw runs with the root frame.
// Text evaluated by the page's own `eval` or `new Function` is not rewritten either.

import { parse } from 'acorn'
import { carrier } from './carrier.js'
import { mayCarry, transform } from '../bundler/context-transform.js'

/** `text` with the calls of `$oc$` added, or `text` itself. */
export function carried (text: string): string {
  // The carrier is this import: the calls the text now makes name the global it installs.
  if (!mayCarry(text) || carrier === undefined) return text
  try {
    return transform(text, parse)?.code ?? text
  } catch {
    return text
  }
}
