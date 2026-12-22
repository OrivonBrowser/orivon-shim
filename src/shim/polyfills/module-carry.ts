// A file loaded at run time gets the rewrite a build gives the app's own files, so the async context follows its
// `await`s too. Only where the build carries the context (`globalThis.$oc$`, ../async-context/carrier.ts).

import { Parser } from 'acorn'
import { mayCarry, transform } from '../bundler/context-transform.js'

/** `code` with the context calls added, or `code` itself: nothing to add, no carrier, or a text the engine is left to reject. */
export function carried (code: string): string {
  if ((globalThis as { $oc$?: unknown }).$oc$ === undefined || !mayCarry(code)) return code
  try {
    return transform(code, (text, options) => Parser.parse(text, options))?.code ?? code
  } catch {
    return code
  }
}
