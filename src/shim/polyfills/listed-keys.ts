// The own keys of a value that is about to be printed, completed or compared, listed as far as a script can.

/**
 * The most elements of a typed array whose own keys are listed. The engine lists a typed array's indices as strings with
 * the rest, 170 ms and 75 MB for a million of them, and refuses ten million ("Too many properties to enumerate"), where
 * Node's own call skips them; past this size only the symbols of a typed array are looked at.
 */
export const MAX_LISTED_ELEMENTS = 1 << 16

// Held from load, so an app that replaces one afterwards changes no answer.
const ownKeys = Reflect.ownKeys
const ownSymbols = Object.getOwnPropertySymbols
const apply = Reflect.apply
const isView = ArrayBuffer.isView
const typedArray = Object.getPrototypeOf(Uint8Array.prototype) as object
const tagOfTyped = Object.getOwnPropertyDescriptor(typedArray, Symbol.toStringTag)?.get as () => string | undefined
const lengthOfTyped = Object.getOwnPropertyDescriptor(typedArray, 'length')?.get as () => number

/** The own keys of `value`; of a typed array longer than `MAX_LISTED_ELEMENTS`, its symbols alone. */
export function listedKeys (value: object): Array<string | symbol> {
  const tooLong = isView(value) && apply(tagOfTyped, value, []) !== undefined && apply(lengthOfTyped, value, []) > MAX_LISTED_ELEMENTS
  return tooLong ? ownSymbols(value) : ownKeys(value)
}
