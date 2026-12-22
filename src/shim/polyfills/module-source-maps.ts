// The one flag Node keeps for source maps: `module.setSourceMapsSupport` writes it, `module.getSourceMapsSupport` and
// `module.findSourceMap` read it, and `process.sourceMapsEnabled` and `process.setSourceMapsEnabled` are the same flag
// under another name. It lives in one place, the registered slot `Symbol.for('orivon.process.sourceMaps')` on the realm's
// global object, because `globals.ts` may import no module and reads and writes the slot itself (as the frozen object
// with no prototype this file hands out), and nothing else in this package keeps a copy of it.
// Kept apart from the cache that holds the maps (module-find-source-map.ts), so reading the flag loads nothing else.
//
// The flag has no effect of its own on `error.stack`: a page's engine builds it, and nothing here rewrites it.

import { invalidArgType, invalidOption } from '../arg-errors.js'

/** What `getSourceMapsSupport` answers. */
export interface SourceMapsSupport {
  readonly enabled: boolean
  readonly nodeModules: boolean
  readonly generatedCode: boolean
}

/** The options of `setSourceMapsSupport`. */
export interface SourceMapsSupportOptions {
  nodeModules?: boolean
  generatedCode?: boolean
}

function frozenSupport (enabled: boolean, nodeModules: boolean, generatedCode: boolean): SourceMapsSupport {
  return Object.freeze({ __proto__: null, enabled, nodeModules, generatedCode } as SourceMapsSupport)
}

const SLOT = Symbol.for('orivon.process.sourceMaps')
const OFF = frozenSupport(false, false, false)

/** The state as a frozen object with no prototype, the same object until the next `setSourceMapsSupport` (or `process.setSourceMapsEnabled`) writes the slot. */
export function getSourceMapsSupport (): SourceMapsSupport {
  return (globalThis as unknown as Record<symbol, SourceMapsSupport | undefined>)[SLOT] ?? OFF
}

/** Whether source maps are on: `process.sourceMapsEnabled`. */
export function isSourceMapsEnabled (): boolean {
  return getSourceMapsSupport().enabled
}

/** Turns source maps on or off, with the options Node 24.11.1 takes; every option not named is reset to `false`. */
export function setSourceMapsSupport (enabled: boolean, options: SourceMapsSupportOptions = Object.freeze({ __proto__: null }) as SourceMapsSupportOptions): void {
  if (typeof enabled !== 'boolean') throw invalidArgType('enabled', 'of type boolean', enabled)
  if (options === null || Array.isArray(options) || typeof options !== 'object') throw invalidArgType('options', 'of type object', options)
  const { nodeModules = false, generatedCode = false } = options
  if (typeof nodeModules !== 'boolean') throw invalidOption('nodeModules', 'of type boolean', nodeModules)
  if (typeof generatedCode !== 'boolean') throw invalidOption('generatedCode', 'of type boolean', generatedCode)
  ;(globalThis as unknown as Record<symbol, SourceMapsSupport>)[SLOT] = frozenSupport(enabled, nodeModules, generatedCode)
}
