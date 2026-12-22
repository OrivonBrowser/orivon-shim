// One Proxy-based mechanism backing every "not yet considered" refusal in
// this package, used at both a whole-module grain (`shell`, `clipboard`) and
// a single-method grain (`dialog`'s methods besides `showOpenDialog`) -- see
// README.md's Design notes for why a real ESM namespace cannot be made to
// do this, and what that leaves genuinely total versus merely curated.
//
// `refusingProxy` itself is generic on purpose (A135): `classify` returns
// the Error to throw directly, rather than a record this file used to
// convert via a hardcoded `refuse()` call, so `src/shim/` can reuse this
// exact function with its own `OrivonShimError`/`ShimRefusalReason` without
// this package knowing that caller exists. See `src/shim/unimplemented.ts`
// for why that reuse happens via a direct import rather than `src/shared/`.

import { refuse } from './errors.js'
import type { ElectronShimError } from './errors.js'

/**
 * What a program or a library looks up on any object without meaning a member of it: `JSON.stringify` asks `toJSON`,
 * `await` asks `then`, a compiled default import asks `__esModule`, React, test matchers and DOM checks ask theirs.
 * A stand-in would be called, or taken for the thing asked about. It matters only to an object that stands for a
 * whole module that is refused, which answers every other name. Symbols pass through to the object already.
 */
const PROBED_NAMES: ReadonlySet<string> = new Set(['__esModule', 'then', 'toJSON', 'inspect', 'constructor', '$$typeof', 'asymmetricMatch', 'nodeType'])

/**
 * The names an object answers with a stand-in: those the real module or object has and `known` does not, from a
 * generated list, or `'any'` for one that stands for a whole module this package does not implement.
 */
export type RefusedNames = readonly string[] | 'any'

/**
 * Wraps `known` so every property already on it works exactly as it does
 * today. A name in `refused` that `known` lacks reads as a function (named
 * after the prop, for a legible stack) whose body throws `classify(prop)`'s
 * Error, so the read is safe and only a CALL refuses by name. Every other
 * name reads `undefined`, as it does on the real object: a library that asks
 * `fs._stat` or `crypto.getFips2` must not be handed a function. `in` and
 * `Object.keys` never show a stand-in. `classify` returns the Error to throw
 * for whatever prop was accessed -- the call sites classify differently (a
 * whole member vs. one extra method on an existing object), which is why it
 * is a parameter rather than a fixed message baked in here.
 */
export function refusingProxy<T extends object> (known: T, classify: (prop: string) => Error, refused: RefusedNames): T {
  const listed = refused === 'any' ? undefined : new Set(refused)
  const standIns = new Map<string, RefusingFunction>()
  return new Proxy(known, {
    get (target, prop, receiver) {
      if (typeof prop === 'symbol' || Reflect.has(target, prop) || (listed === undefined ? PROBED_NAMES.has(prop) : !listed.has(prop))) {
        return Reflect.get(target, prop, receiver)
      }
      let standIn = standIns.get(prop)
      if (standIn === undefined) {
        standIn = refusingFunction(prop, classify)
        standIns.set(prop, standIn)
      }
      return standIn
    }
  })
}

/**
 * The value `refusingProxy`'s `get` trap returns for a prop nothing backs.
 * Reading it is inert -- `typeof` sees a function (matching real Node, which
 * really does have most of this surface as callable), and optional
 * chaining/destructuring never trip over it -- so a defensive
 * feature-detection check is never fooled into crashing on the mere read.
 * Only calling it does what #186/A135 built this whole mechanism for.
 */
type RefusingFunction = (...args: readonly unknown[]) => never

function refusingFunction (prop: string, classify: (prop: string) => Error): RefusingFunction {
  // A `function`, never an arrow: an arrow has no prototype, so `new`,
  // `class X extends member` and `x instanceof member` would each fail with a
  // bare TypeError instead of this refusal (or, for instanceof, `false`).
  const fn = function (): never { throw classify(prop) }
  Object.defineProperty(fn, 'name', { value: prop, configurable: true })
  return fn
}

/** The 'unimplemented' reason's one wording, shared by every call site below so every such refusal reads the same. */
export function notConsidered (api: string): ElectronShimError {
  return refuse(
    api,
    'unimplemented',
    `Orivon's electron compatibility package does not implement '${api}'; nothing has ` +
      'decided whether it will (compatibility-matrix.md Table 2). This is real Electron surface ' +
      'this package has not yet considered -- distinct from a refusal by design or a feature ' +
      'that is planned but not built yet.'
  )
}

/**
 * A stand-in for a whole Electron module this package does not implement at
 * all (`shell`, `clipboard`, ...). Every property call throws, naming the
 * member and the property together (`shell.openExternal`) -- reading one
 * first, the way a porting app's own defensive check does, stays safe (A169).
 */
export function unimplementedMember (api: string): object {
  return refusingProxy({}, (prop) => notConsidered(`${api}.${prop}`), 'any')
}
