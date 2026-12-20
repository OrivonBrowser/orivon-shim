// What the key derivation tests set beside Node's own: the outcome of a call, as the bytes it returns or the name, code
// and message of the error it throws, so a derived key and an argument error are each held to Node's.

export interface DescribedError { readonly name: string, readonly code: string | undefined, readonly message: string }
export type Outcome = { readonly value: string } | { readonly error: DescribedError }

/** Hex of an `ArrayBuffer`, a `Buffer` or any view. */
export function hexOf (value: unknown): string {
  if (value instanceof ArrayBuffer) return Buffer.from(value).toString('hex')
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')
  throw new Error(`not bytes: ${String(value)}`)
}

export function describeError (error: unknown): DescribedError {
  const { name, code, message } = error as { name: string, code?: string, message: string }
  return { name, code, message }
}

/** What a synchronous call returns, as hex, or the error it throws. */
export function outcomeOf (run: () => unknown): Outcome {
  try {
    return { value: hexOf(run()) }
  } catch (error) {
    return { error: describeError(error) }
  }
}

/** What a call with a callback gives: the error it throws at once, or the one or the bytes it gives the callback. */
export async function callbackOutcome (start: (callback: (error: Error | null, value?: unknown) => void) => void): Promise<Outcome> {
  return await new Promise((resolve) => {
    try {
      start((error, value) => { resolve(error === null ? { value: hexOf(value) } : { error: describeError(error) }) })
    } catch (error) {
      resolve({ error: describeError(error) })
    }
  })
}

/** Values of every type an argument can wrongly be, none of which makes Node's own check crash. */
export const WRONG_VALUES: ReadonlyArray<readonly [string, unknown]> = [
  ['undefined', undefined], ['null', null], ['a number', 5], ['NaN', NaN], ['Infinity', Infinity], ['a float', 1.5], ['a negative number', -1],
  ['a bigint', 5n], ['a symbol', Symbol('x')], ['true', true], ['a string', 'abc'], ['a long string', 'a'.repeat(40)], ['a string with a quote', "it's"],
  ['a string with both quotes', 'it\'s "x"'], ['a string with a newline', 'a\nb'], ['a named function', function named () {}], ['an arrow', () => {}],
  ['a class', class Foo {}], ['an object', {}], ['an array', [1, 2]], ['a null-prototype object', Object.create(null) as object], ['a class instance', new (class Foo {})()],
  ['an anonymous class instance', new (class {})()], ['a Map', new Map()], ['a Date', new Date(0)], ['a number beyond 2^32', 2 ** 40], ['a number past a trillion', 1e21]
]
