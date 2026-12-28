// The transform for text that no build reads: what `require`, `import()` and `vm` run at run time. A file that holds no
// `async`, `await` or `new Promise` is not parsed. Where the text cannot be read, it runs as written: it loses the
// store across an `await`, and takes another's only as README.md says of `enterWith`: a callback no transform saw runs
// with the root frame.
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

const known = new WeakMap<object, Map<string, string>>()

/** `carried(text)` for a part of a `script` that may run many times: each part is parsed and rewritten at its first run. */
export function carriedOnce (script: object, text: string): string {
  let parts = known.get(script)
  if (parts === undefined) known.set(script, parts = new Map())
  let made = parts.get(text)
  if (made === undefined) parts.set(text, made = carried(text))
  return made
}
