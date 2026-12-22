// A function is named after its binding, and a bundle does not keep the binding's name: esbuild renames one that
// collides with another module's (`ok` becomes `ok2`) and, minified, every one. A module that exports a function or a
// class for Node's name to show (`fn.name`, `util.inspect` of an instance, a stack frame) pins it here, with the name
// as a string no bundler touches. bundler/tests/bundled-names.test.ts bundles every module both ways and compares
// each name with Node's, so a module that adds an export it does not pin fails there.

/** The function at `path` below `root`: a property of `root`, or its static member, or its prototype method. */
function reach (root: object, path: string): unknown {
  if (path === '(default)') return root
  const split = path.search(/[.#]/)
  const holder = (root as Record<string, unknown>)[split < 0 ? path : path.slice(0, split)]
  if (split < 0) return holder
  const owner = path[split] === '#' ? (holder as { readonly prototype?: unknown } | null | undefined)?.prototype : holder
  if (typeof owner !== 'function' && (typeof owner !== 'object' || owner === null)) return undefined
  return Object.getOwnPropertyDescriptor(owner, path.slice(split + 1))?.value
}

/**
 * Gives each function `names` reaches from `root` the name Node has for it, and returns `root`. A path is `key` for an
 * export, `key.member` for a static method or a function inside an exported object, `key#member` for a prototype
 * method, and `(default)` for `root` itself. A path that reaches no function is left alone.
 */
export function pinNames<T extends object> (root: T, names: Readonly<Record<string, string>>): T {
  for (const [path, name] of Object.entries(names)) {
    const pinned = reach(root, path)
    if (typeof pinned === 'function') Reflect.defineProperty(pinned, 'name', { value: name })
  }
  return root
}
