// ES modules evaluated from their source, for a page the shim writes where a module cannot be loaded by address: the
// site's policy blocks a script of the app's files, and `eval` takes no module. Each module is rewritten by the shim's
// `node:module` (imports, exports, `import()`, `import.meta`), then linked here: one instance per address, live
// bindings, cycles and top-level `await` as the engine has them.

/** A module's rewritten text and what it asks of others, as the shim's `node:module` answers it. */
export interface Transformed {
  /** A generator function expression taking the module's scope object. */
  readonly code: string
  readonly async: boolean
  readonly requests: ReadonlyArray<{ readonly specifier: string, readonly attributes: Readonly<Record<string, string>> }>
  readonly imports: ReadonlyArray<{ readonly request: number, readonly name: string }>
  readonly localExports: readonly string[]
  readonly indirectExports: ReadonlyArray<{ readonly request: number, readonly name: string, readonly as: string }>
  readonly starExports: readonly number[]
}

export interface Toolkit {
  readonly transform: (source: string) => Transformed
  /** A script's text with each `import(...)` calling `__ovImport`, or `undefined` when it holds none. */
  readonly rewriteDynamicImports: (source: string) => string | undefined
}

/** The rewrite held by the runtime's `module`, or `undefined` in a runtime without it. */
export function moduleToolkit (module: unknown): Toolkit | undefined {
  return (module as { [key: symbol]: Toolkit | undefined } | undefined)?.[Symbol.for('orivon.module.transform')]
}

export interface LinkHost {
  /** The source at `url`, or `undefined` where there is none. */
  readonly read: (url: string) => string | undefined | Promise<string | undefined>
  /** Where the modules are evaluated: an indirect `eval` of the page, or the scope of a content script. */
  readonly evaluate: (code: string) => unknown
  /** The error every `import()` fails with where the context allows none, as a service worker's. */
  readonly refuse?: () => unknown
  /** A module the engine loads by its address itself, or `undefined` for one linked here. `type`: the import's `with { type }`. */
  readonly outside?: (url: string, type: string | undefined) => Promise<Record<string, unknown> | undefined> | undefined
}

/**
 * The script that imports an address with the engine, asking for `type` where the import names one, so that what was
 * imported as data is never run.
 */
export const ENGINE_IMPORT = '(function (address, type) { return type === undefined ' +
  '? import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ address) ' +
  ': import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ address, { with: { type: type } }) })'
export type EngineImport = (address: string, type?: string) => Promise<Record<string, unknown>>

/** The types a browser's `with { type }` takes. */
const TYPES: ReadonlySet<string> = new Set(['json', 'css'])

export interface Linker {
  /** `import(specifier)` from the module or script at `parent`. */
  readonly import: (specifier: unknown, parent: string, options?: unknown) => Promise<Record<string, unknown>>
  /** Runs `source` as the module at `url`, which no other module need be able to read. */
  readonly run: (source: string, url: string) => Promise<Record<string, unknown>>
}

interface Record_ {
  readonly url: string
  readonly namespace: Record<string, unknown>
  readonly getters: Map<string, () => unknown>
  module?: Transformed
  deps: Record_[]
  generator?: Generator | AsyncGenerator
  instantiated?: Promise<unknown>
  state: 'new' | 'evaluating' | 'done'
  pending?: Promise<void>
  failure?: { readonly error: unknown }
  loading?: Promise<void>
}

/** `specifier` as an address, from the module at `parent`; a bare name is no address in a page. */
export function resolveModule (specifier: string, parent: string): string {
  if (!/^(?:\/|\.\.?\/|[a-z][a-z0-9+.-]*:)/i.test(specifier)) {
    throw new TypeError(`Failed to resolve module specifier "${specifier}". Relative references must start with either "/", "./", or "../".`)
  }
  return new URL(specifier, parent).href
}

const newRecord = (url: string): Record_ => ({
  url, namespace: Object.create(null) as Record<string, unknown>, getters: new Map(), deps: [], state: 'new'
})

export function createLinker (toolkit: Toolkit, host: LinkHost): Linker {
  const records = new Map<string, Record_>()

  const fill = (record: Record_, getters: ReadonlyMap<string, () => unknown>): void => {
    if (Object.isFrozen(record.getters)) return
    // orivon:locked-global -- a module namespace the linker made, never a page global
    for (const name of [...getters.keys()].sort()) Reflect.defineProperty(record.namespace, name, { enumerable: true, get: getters.get(name) as () => unknown })
    // orivon:locked-global -- a module namespace the linker made, never a page global
    Reflect.defineProperty(record.namespace, Symbol.toStringTag, { value: 'Module' })
    Object.preventExtensions(record.namespace)
    Object.freeze(record.getters)
  }

  /** A record with its source read and rewritten, or its namespace already made. */
  const loadOne = async (record: Record_, type: string | undefined, source?: string): Promise<void> => {
    const unsupported = (): TypeError => new TypeError(`Failed to import ${record.url}: "${String(type)}" is not a supported import type here.`)
    if (type !== undefined && !TYPES.has(type)) throw unsupported()
    const namespace = source === undefined ? await host.outside?.(record.url, type) : undefined
    if (namespace !== undefined) {
      fill(record, new Map(Object.keys(namespace).map((name) => [name, () => namespace[name]])))
      record.state = 'done'
      return
    }
    const text = source ?? await host.read(record.url)
    if (text === undefined) throw new TypeError(`Failed to fetch dynamically imported module: ${record.url}`)
    if (type === 'json') {
      const value: unknown = (host.evaluate('JSON') as JSON).parse(text)
      fill(record, new Map([['default', () => value]]))
      record.state = 'done'
      return
    }
    // A style sheet is the engine's to make: linked here it would be run.
    if (type !== undefined) throw unsupported()
    record.module = toolkit.transform(text)
  }

  /** Reads `root` and every module under it, each once. */
  const graph = async (root: Record_, type: string | undefined, source?: string): Promise<Record_[]> => {
    const seen = new Set<Record_>([root])
    const queue: Array<{ record: Record_, type: string | undefined, source?: string | undefined }> = [{ record: root, type, source }]
    for (const each of queue) {
      each.record.loading ??= loadOne(each.record, each.type, each.source).catch((error: unknown) => {
        records.delete(each.record.url)
        throw error
      })
      await each.record.loading
      const requests = each.record.module?.requests ?? []
      each.record.deps = requests.map((request, index) => {
        const known = each.record.deps[index]
        if (known !== undefined) return known
        const url = resolveModule(request.specifier, each.record.url)
        let dep = records.get(url)
        if (dep === undefined) { dep = newRecord(url); records.set(url, dep) }
        return dep
      })
      each.record.deps.forEach((dep, index) => {
        if (seen.has(dep)) return
        seen.add(dep)
        queue.push({ record: dep, type: requests[index]?.attributes['type'] })
      })
    }
    return [...seen]
  }

  const instantiate = (target: Record_): void => {
    const module = target.module
    if (module === undefined || target.generator !== undefined) return
    const factory = host.evaluate(`${module.code}\n//# sourceURL=${target.url}`) as (scope: object) => Generator | AsyncGenerator
    const generator = factory({
      deps: target.deps.map((dep) => dep.namespace),
      exports: (getters: Record<string, () => unknown>) => { for (const [name, get] of Object.entries(getters)) own.set(target, (own.get(target) ?? new Map<string, () => unknown>()).set(name, get)) },
      meta: { url: target.url, resolve: (specifier: string) => resolveModule(specifier, target.url) },
      import: async (specifier: unknown, options?: unknown) => {
        if (host.refuse !== undefined) throw host.refuse()
        return await load(specifier, target.url, options)
      }
    })
    const first = generator.next()
    if (module.async) target.instantiated = first as Promise<unknown>
    target.generator = generator
  }

  /** The getters each module's own text holds. */
  const own = new WeakMap<Record_, Map<string, () => unknown>>()

  /** The getter of an export: `undefined` when there is none, `null` when two `export *` give it. */
  const exportOf = (target: Record_, name: string, seen: Set<string>): (() => unknown) | null | undefined => {
    if (target.module === undefined) return Object.prototype.hasOwnProperty.call(target.namespace, name) ? () => target.namespace[name] : undefined
    const key = `${target.url}\0${name}`
    if (seen.has(key)) return undefined
    seen.add(key)
    const local = own.get(target)?.get(name)
    if (local !== undefined) return local
    const indirect = target.module.indirectExports.find((one) => one.as === name)
    if (indirect !== undefined) {
      const dep = target.deps[indirect.request] as Record_
      return indirect.name === '*' ? () => dep.namespace : exportOf(dep, indirect.name, seen)
    }
    if (name === 'default') return undefined
    let found: (() => unknown) | undefined
    for (const request of target.module.starExports) {
      const one = exportOf(target.deps[request] as Record_, name, new Set(seen))
      if (one === null) return null
      if (one === undefined) continue
      if (found !== undefined && found !== one) return null
      found = one
    }
    return found
  }

  const names = (target: Record_, seen: Set<Record_>): Set<string> => {
    if (target.module === undefined) return new Set(Object.keys(target.namespace))
    const all = new Set<string>()
    if (seen.has(target)) return all
    seen.add(target)
    for (const name of target.module.localExports) all.add(name)
    for (const one of target.module.indirectExports) all.add(one.as)
    for (const request of target.module.starExports) for (const name of names(target.deps[request] as Record_, seen)) if (name !== 'default') all.add(name)
    return all
  }

  const check = (target: Record_): void => {
    if (target.module === undefined) return
    for (const { request, name } of [...target.module.imports, ...target.module.indirectExports]) {
      if (name === '*') continue
      const found = exportOf(target.deps[request] as Record_, name, new Set())
      if (found !== undefined && found !== null) continue
      const { specifier } = target.module.requests[request] as { specifier: string }
      throw new SyntaxError(found === null
        ? `The requested module '${specifier}' contains conflicting star exports for name '${name}'`
        : `The requested module '${specifier}' does not provide an export named '${name}'`)
    }
    const getters = new Map<string, () => unknown>()
    for (const name of names(target, new Set())) {
      const found = exportOf(target, name, new Set())
      if (typeof found === 'function') getters.set(name, found)
    }
    fill(target, getters)
  }

  const fail = (target: Record_, error: unknown): never => {
    target.failure = { error }
    delete target.pending
    throw error
  }

  const step = (target: Record_): void | Promise<void> => {
    const done = (): void => { target.state = 'done'; delete target.pending }
    try {
      const running = target.generator?.next()
      if (target.module?.async !== true) done()
      else return (running as Promise<unknown>).then(done, (error: unknown) => fail(target, error))
    } catch (error) {
      fail(target, error)
    }
  }

  /** Evaluates what `target` imports, then `target`; `active` holds this walk's modules, so a cycle is entered once. */
  const evaluate = (target: Record_, active: Set<Record_>): void | Promise<void> => {
    if (target.failure !== undefined) throw target.failure.error
    if (target.state === 'done' || active.has(target)) return
    if (target.state === 'evaluating') return target.pending
    active.add(target)
    target.state = 'evaluating'
    const waits: Array<Promise<void>> = []
    try {
      for (const dep of target.deps) {
        const pending = evaluate(dep, active)
        if (pending !== undefined) waits.push(pending)
      }
    } catch (error) {
      fail(target, error)
    }
    const result = waits.length === 0
      ? step(target)
      : Promise.all(waits).then(async () => { await step(target) }, (error: unknown) => fail(target, error))
    if (result === undefined) return
    target.pending = result
    return result
  }

  const link = async (root: Record_, type: string | undefined, source?: string): Promise<Record<string, unknown>> => {
    const all = await graph(root, type, source)
    if (root.state === 'new') {
      for (const each of all) if (each.state === 'new') instantiate(each)
      for (const each of all) if (each.state === 'new') check(each)
    }
    await evaluate(root, new Set())
    return root.namespace
  }

  async function load (specifier: unknown, parent: string, options?: unknown): Promise<Record<string, unknown>> {
    const url = resolveModule(`${specifier as string}`, parent)
    let record = records.get(url)
    if (record === undefined) { record = newRecord(url); records.set(url, record) }
    return await link(record, (options as { with?: { type?: string } } | undefined)?.with?.type)
  }

  return {
    import: load,
    run: async (source, url) => await link(newRecord(url), undefined, source)
  }
}
