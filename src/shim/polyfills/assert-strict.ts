// `assert/strict` module target (module-map.ts): `assert.strict` itself, as Node's `require('assert/strict')` is, with
// each of its members as a named export. A name `assert.strict` lacks refuses by name, as it does on `assert`
// (generated/assert-strict.ts).

import { strict } from './assert.js'
import * as standIns from './generated/assert-strict.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/assert-strict.js'

// `assert.strict` is the page's own function, which lacks the members the stand-ins name. Each is set on it, unless it has
// the member, as the function that refuses by name: a bundle that asks the runtime for this module then reads what a bundle
// that carries it reads, and a member `assert.strict` is later given is never covered.
for (const [name, standIn] of Object.entries(standIns)) {
  // orivon:locked-global -- `strict` is the assert module's own function, never a page global; each member is written, enumerable and configurable, as `assert`'s others are
  if (name !== 'DATA_GAPS' && !(name in strict)) Object.defineProperty(strict, name, { value: standIn, writable: true, enumerable: true, configurable: true })
}

export const {
  AssertionError, deepEqual, deepStrictEqual, doesNotReject, doesNotThrow, equal, fail, match, notDeepEqual, notDeepStrictEqual,
  notEqual, notStrictEqual, ok, rejects, strictEqual, throws
} = strict

export { strict }

export default strict
