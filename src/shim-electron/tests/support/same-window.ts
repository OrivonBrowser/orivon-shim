// The `window` of a frame as a browser gives it: one object for every document the frame shows, while what was defined
// on it goes with its document. What is read, written or defined on `window` reaches the global of the document shown.

export function sameWindow<T extends object> (first: T): { readonly window: T, load: (next: T) => void } {
  let shown = first
  const window = new Proxy({} as T, {
    get: (_, key) => Reflect.get(shown, key) as unknown,
    set: (_, key, value) => Reflect.set(shown, key, value),
    has: (_, key) => Reflect.has(shown, key),
    deleteProperty: (_, key) => Reflect.deleteProperty(shown, key),
    // orivon:locked-global -- `shown` is a test's own stand-in for a global, never a page's
    defineProperty: (_, key, descriptor) => Reflect.defineProperty(shown, key, descriptor),
    getOwnPropertyDescriptor: (_, key) => {
      const found = Reflect.getOwnPropertyDescriptor(shown, key)
      return found === undefined ? undefined : { ...found, configurable: true }
    },
    ownKeys: () => Reflect.ownKeys(shown),
    getPrototypeOf: () => Reflect.getPrototypeOf(shown)
  })
  return { window, load: (next) => { shown = next } }
}
