// The options an `Assert` instance keeps, and how an assertion method reads them. Node's methods read
// `this?.[kOptions]` rather than `this[kOptions]`: a method taken off an instance (`const { strictEqual } = assert`)
// has no `this` and answers with the defaults, so every method here does the same through `diffOf`.

export type DiffMode = 'simple' | 'full'

export interface AssertOptions {
  readonly diff?: DiffMode | undefined
  readonly strict?: boolean | undefined
  readonly skipPrototype?: boolean | undefined
}

/** The key an `Assert` instance holds its options under: not enumerable, not writable, and never a string. */
export const kOptions = Symbol('options')

/** The diff mode of the instance a method was called on, `undefined` (the error's own default) when there is none. */
export function diffOf (self: unknown): DiffMode | undefined {
  return (self as { [kOptions]?: AssertOptions } | null | undefined)?.[kOptions]?.diff
}

/** A descriptor (or options object) with no prototype, so nothing an app adds to `Object.prototype` is read through it. */
export function nullPrototype<T extends object> (value: T): T {
  return Object.setPrototypeOf(value, null) as T
}
