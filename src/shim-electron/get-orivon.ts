// `getOrivon`, which the `electron` module exports beside Electron's own names: the page's `window.orivon`, for an
// app that reaches Orivon's API through `electron`. The realm's module owns it (`runtime.ts`), so a bundle that shares
// the runtime reads the same function a bundle that carries the module does.

import type { Orivon } from '../contracts/capability-api.js'
import { refuse } from './errors.js'

/** The page's `window.orivon`, which the module runs on. Throws by name where the page has none. */
export function getOrivon (): Orivon {
  const found = (globalThis as { orivon?: Orivon }).orivon
  if (found === undefined) throw refuse('getOrivon', 'invalid-usage', 'The electron module needs window.orivon, which only exists inside a Web3site\'s tab.')
  return found
}
