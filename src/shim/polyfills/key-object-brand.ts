// `util.types.isKeyObject`, without `util` carrying `crypto`'s key code: the file that makes `KeyObject`s files its
// check here as it loads, and until it has, no value is one.

let check: (value: unknown) => boolean = () => false

export function registerKeyObjectCheck (isKeyObject: (value: unknown) => boolean): void {
  check = isKeyObject
}

export const isKeyObject = (value: unknown): boolean => check(value)
