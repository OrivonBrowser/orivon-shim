// A structural comparison of two values from the same realm, strict about what a cloned value is made of: property
// attributes, holes, `-0`, the kind of a typed array and the bytes under a view. A `Buffer` of the shim and one of
// Node are the same kind here, as their classes differ by design.

const tagOf = (value: unknown): string => Object.prototype.toString.call(value).slice(8, -1)

function bytesOf (view: ArrayBufferView): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}

function sameBytes (actual: Uint8Array, expected: Uint8Array): boolean {
  return actual.length === expected.length && actual.every((byte, index) => byte === expected[index])
}

const isView = (value: object): value is ArrayBufferView => ArrayBuffer.isView(value)

/** The first difference between `actual` and `expected`, as a path and a reason, or `undefined` when they are the same. */
export function difference (actual: unknown, expected: unknown, path = 'value', seen = new Map<object, object>()): string | undefined {
  if (typeof actual !== 'object' || actual === null || typeof expected !== 'object' || expected === null) {
    return Object.is(actual, expected) ? undefined : `${path}: ${String(actual)} is not ${String(expected)}`
  }
  const known = seen.get(actual)
  if (known !== undefined) return known === expected ? undefined : `${path}: a repeated reference points elsewhere`
  seen.set(actual, expected)
  const tag = tagOf(actual)
  if (tag !== tagOf(expected)) return `${path}: ${tag} is not ${tagOf(expected)}`
  const nested = (key: string, a: unknown, b: unknown): string | undefined => difference(a, b, `${path}.${key}`, seen)

  if (isView(actual) && isView(expected)) {
    if ((actual.constructor.name === 'Buffer') !== (expected.constructor.name === 'Buffer')) return `${path}: only one is a Buffer`
    if (!sameBytes(bytesOf(actual), bytesOf(expected))) return `${path}: the bytes differ`
    return undefined
  }
  if (actual instanceof ArrayBuffer && expected instanceof ArrayBuffer) {
    const resizing = (buffer: ArrayBuffer): [unknown, unknown] => [(buffer as { resizable?: boolean }).resizable, (buffer as { maxByteLength?: number }).maxByteLength]
    if (resizing(actual).join() !== resizing(expected).join()) return `${path}: resizable or maximum length differs`
    return sameBytes(new Uint8Array(actual), new Uint8Array(expected)) ? undefined : `${path}: the bytes differ`
  }
  if (actual instanceof Date && expected instanceof Date) return Object.is(actual.getTime(), expected.getTime()) ? undefined : `${path}: ${actual.getTime()} is not ${expected.getTime()}`
  if (actual instanceof RegExp && expected instanceof RegExp) return actual.source === expected.source && actual.flags === expected.flags ? undefined : `${path}: ${String(actual)} is not ${String(expected)}`
  if (actual instanceof Map && expected instanceof Map) {
    if (actual.size !== expected.size) return `${path}: ${actual.size} entries, expected ${expected.size}`
    const left = [...actual]
    const right = [...expected]
    for (let index = 0; index < left.length; index++) {
      const found = nested(`key${index}`, left[index]![0], right[index]![0]) ?? nested(`value${index}`, left[index]![1], right[index]![1])
      if (found !== undefined) return found
    }
    return undefined
  }
  if (actual instanceof Set && expected instanceof Set) {
    if (actual.size !== expected.size) return `${path}: ${actual.size} entries, expected ${expected.size}`
    const left = [...actual]
    const right = [...expected]
    for (let index = 0; index < left.length; index++) {
      const found = nested(`item${index}`, left[index], right[index])
      if (found !== undefined) return found
    }
    return undefined
  }
  if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) return `${path}: the prototypes differ`
  if (tag === 'Boolean' || tag === 'Number' || tag === 'String' || tag === 'BigInt') {
    const found = nested('valueOf()', (actual as { valueOf: () => unknown }).valueOf(), (expected as { valueOf: () => unknown }).valueOf())
    if (found !== undefined) return found
  }
  // An error's own `stack` is an accessor in one engine and a data property in another, and its keys come in the order the
  // engine made them: neither is part of what was cloned, so the stack is compared by value and the keys as a set.
  const isError = actual instanceof Error
  const ordered = (object: object): Array<string | symbol> => {
    const own = Reflect.ownKeys(object)
    return isError ? own.filter((key) => key !== 'stack').sort() : own
  }
  const keys = ordered(actual)
  const wanted = ordered(expected)
  if (keys.length !== wanted.length || keys.some((key, index) => key !== wanted[index])) return `${path}: own keys [${keys.map(String).join(',')}] are not [${wanted.map(String).join(',')}]`
  if (isError) {
    const found = nested('stack', (actual as Error).stack, (expected as Error).stack)
    if (found !== undefined) return found
  }
  for (const key of keys) {
    const left = Object.getOwnPropertyDescriptor(actual, key)!
    const right = Object.getOwnPropertyDescriptor(expected, key)!
    if (left.enumerable !== right.enumerable || left.writable !== right.writable || left.configurable !== right.configurable) return `${path}.${String(key)}: attributes differ`
    const found = nested(String(key), left.value, right.value)
    if (found !== undefined) return found
  }
  return undefined
}
