// The browser storage of a partition. A tab's origin has one `localStorage`, `sessionStorage`, `indexedDB` and
// `caches`, and Electron gives each session its own. A page whose window is in another session than the tab's sees
// those four through a prefix on every name: its keys, databases and caches are its partition's, listing shows them
// without the prefix, and `storage` events of other partitions never reach it. The tab's own session keeps the bare
// names, whichever partition it is. So does the default session where the tab is in another one: it shares the bare
// names with the tab, and clearing it leaves them.
//
// A partition without `persist:` has a token of this run in its prefix, so it starts empty; what earlier runs left is
// removed when a run first opens one, except what a page still open holds (the Web Locks say which).
//
// Where the origin holds a partition, a page that keeps the bare names is shown them alone (`hidePartitions`): its
// listings leave the partitions' names out and its `clear` leaves their keys.

/** What every name of a partition's storage begins with. */
export const PARTITION_ROOT = 'orivon-partition/'
const MEMORY_ROOT = `${PARTITION_ROOT}m/`
const LOCK = 'orivon-partition-run:'

/** Where the persistent session that has the plain names is written, as JSON: its folder, `''` for the default one. */
const BARE_OWNER = `${PARTITION_ROOT}bare`

/** The session an earlier page wrote down as the plain names' own, or `undefined`. */
export function bareOwner (native: NativeStorages): string | undefined {
  try {
    const folder: unknown = JSON.parse(native.localStorage?.getItem(BARE_OWNER) ?? 'null')
    return typeof folder === 'string' ? folder : undefined
  } catch { return undefined }
}

export function writeBareOwner (native: NativeStorages, folder: string): void {
  // A full or refused storage leaves the order of the windows to decide, as it did before anything was written.
  try { native.localStorage?.setItem(BARE_OWNER, JSON.stringify(folder)) } catch { /* see above */ }
}

/** The storage of one page's realm as the browser gives it, read before anything replaces it. */
export interface NativeStorages {
  readonly localStorage: Storage | undefined
  readonly sessionStorage: Storage | undefined
  readonly indexedDB: IDBFactory | undefined
  readonly caches: CacheStorage | undefined
  readonly navigator: Navigator | undefined
}

export type StorageRealm = Record<string, any>

/** A member that answers `undefined` where reading it throws, as in a page whose origin is opaque. */
const read = <T>(realm: StorageRealm, name: string): T | undefined => {
  try { return (realm[name] as T | null) ?? undefined } catch { return undefined }
}

export function nativeStorages (realm: StorageRealm): NativeStorages {
  return {
    localStorage: read(realm, 'localStorage'),
    sessionStorage: read(realm, 'sessionStorage'),
    indexedDB: read(realm, 'indexedDB'),
    caches: read(realm, 'caches'),
    navigator: read(realm, 'navigator')
  }
}

function keysOf (storage: Storage, prefix: string): string[] {
  const found: string[] = []
  for (let at = 0; at < storage.length; at++) {
    const key = storage.key(at)
    if (key !== null && key.startsWith(prefix)) found.push(key)
  }
  return found
}

/** `true` for a name no partition holds. */
const bare = (name: string): boolean => !name.startsWith(PARTITION_ROOT)

/**
 * A `Storage` over the keys of `real` that begin with `prefix`, under their names without it: methods, named properties
 * and listing. `shown` leaves keys out of the listing and of `clear`.
 */
export function scopedStorage (real: Storage, prefix: string, prototype: object | null, shown: (key: string) => boolean = () => true): Storage {
  const held = (): string[] => keysOf(real, prefix).filter(shown)
  const own = (): string[] => held().map((key) => key.slice(prefix.length))
  const methods: Record<string, unknown> = {
    getItem: (key: unknown) => real.getItem(prefix + String(key)),
    setItem: (key: unknown, value: unknown) => { real.setItem(prefix + String(key), String(value)) },
    removeItem: (key: unknown) => { real.removeItem(prefix + String(key)) },
    clear: () => { for (const key of held()) real.removeItem(key) },
    key: (index: unknown) => own()[Number(index) >>> 0] ?? null
  }
  const target = Object.create(prototype) as Record<string | symbol, unknown>
  const stored = (name: string | symbol): string | null => typeof name === 'string' ? real.getItem(prefix + name) : null
  const builtin = (name: string | symbol): boolean => typeof name === 'symbol' || name === 'length' || Object.hasOwn(methods, name) || name in target
  return new Proxy(target, {
    get: (_, name) => {
      if (name === 'length') return own().length
      if (typeof name === 'string' && Object.hasOwn(methods, name)) return methods[name]
      if (typeof name === 'symbol' || name in target) return Reflect.get(target, name)
      return stored(name) ?? undefined
    },
    set: (_, name, value) => {
      if (typeof name === 'symbol') return Reflect.set(target, name, value)
      real.setItem(prefix + name, String(value))
      return true
    },
    has: (_, name) => builtin(name) || stored(name) !== null,
    deleteProperty: (_, name) => {
      if (typeof name === 'symbol') return Reflect.deleteProperty(target, name)
      real.removeItem(prefix + name)
      return true
    },
    ownKeys: () => own(),
    getOwnPropertyDescriptor: (_, name) => {
      const value = stored(name)
      return value === null ? undefined : { value, writable: true, enumerable: true, configurable: true }
    },
    // The proxy's `set` is what an assignment reaches; a definition stores the value too.
    defineProperty: (_, name, descriptor) => {
      if (typeof name === 'string') real.setItem(prefix + name, String(descriptor.value))
      return true
    }
  }) as unknown as Storage
}

/** An `indexedDB` whose databases are those of `real` named with `prefix`; a database opened by it answers its name without it. */
export function scopedIndexedDB (real: IDBFactory, prefix: string, prototype: object | null): IDBFactory {
  return Object.assign(Object.create(prototype) as object, {
    open (name: string, version?: number): IDBOpenDBRequest {
      const request = version === undefined ? real.open(prefix + String(name)) : real.open(prefix + String(name), version)
      const rename = (): void => {
        const database = request.result
        Object.defineProperty(database, 'name', { configurable: true, get: () => String(name) })
      }
      request.addEventListener('upgradeneeded', rename)
      request.addEventListener('success', rename)
      return request
    },
    deleteDatabase: (name: string) => real.deleteDatabase(prefix + String(name)),
    async databases (): Promise<IDBDatabaseInfo[]> {
      return (await real.databases()).filter((info) => info.name?.startsWith(prefix) === true)
        .map((info) => ({ ...info, name: (info.name as string).slice(prefix.length) }))
    },
    cmp: (first: unknown, second: unknown) => real.cmp(first, second)
  }) as IDBFactory
}

/** A `caches` whose caches are those of `real` named with `prefix`. */
export function scopedCaches (real: CacheStorage, prefix: string, prototype: object | null): CacheStorage {
  const keys = async (): Promise<string[]> => (await real.keys()).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
  return Object.assign(Object.create(prototype) as object, {
    open: async (name: string) => await real.open(prefix + String(name)),
    has: async (name: string) => await real.has(prefix + String(name)),
    delete: async (name: string) => await real.delete(prefix + String(name)),
    keys,
    async match (request: RequestInfo | URL, options?: MultiCacheQueryOptions): Promise<Response | undefined> {
      for (const name of options?.cacheName === undefined ? await keys() : [options.cacheName]) {
        if (!await real.has(prefix + name)) continue
        const found = await (await real.open(prefix + name)).match(request, options)
        if (found !== undefined) return found
      }
      return undefined
    }
  }) as CacheStorage
}

/** The listings of a factory or a cache store as the browser gives them, where `hidePartitions` replaced them. */
const unhidden = new WeakMap<object, () => Promise<any>>()

const databasesOf = async (factory: IDBFactory | undefined): Promise<IDBDatabaseInfo[]> =>
  factory?.databases === undefined ? [] : await (unhidden.get(factory) as IDBFactory['databases'] | undefined ?? factory.databases.bind(factory))()

const cacheNamesOf = async (caches: CacheStorage | undefined): Promise<string[]> =>
  caches === undefined ? [] : await (unhidden.get(caches) as CacheStorage['keys'] | undefined ?? caches.keys.bind(caches))()

/** `true` where the origin holds a partition's database or cache. */
export async function holdsPartitions (native: NativeStorages): Promise<boolean> {
  return (await databasesOf(native.indexedDB)).some((info) => !bare(info.name ?? '')) || !(await cacheNamesOf(native.caches)).every(bare)
}

/** `true` where the origin's `localStorage` holds a partition's key. */
export function holdsPartitionKeys (native: NativeStorages): boolean {
  return native.localStorage !== undefined && keysOf(native.localStorage, PARTITION_ROOT).length > 0
}

/**
 * Shows a page of the bare names those alone: `localStorage` and `sessionStorage` answer a view of them, `clear` on a
 * reference taken before leaves the partitions' keys, and `indexedDB.databases`, `caches.keys` and `caches.match`
 * leave the partitions' out. Answers the view that stands for a storage of the realm.
 */
export function hidePartitions (realm: StorageRealm, native: NativeStorages): (area: unknown) => Storage | undefined {
  const views = new Map<unknown, Storage>()
  for (const [name, storage] of [['localStorage', native.localStorage], ['sessionStorage', native.sessionStorage]] as const) {
    if (storage !== undefined) views.set(storage, scopedStorage(storage, '', Object.getPrototypeOf(storage) as object | null, bare))
  }
  const local = views.get(native.localStorage)
  const session = views.get(native.sessionStorage)
  if (local) Object.defineProperty(realm, 'localStorage', { configurable: true, enumerable: true, get: () => local })
  if (session) Object.defineProperty(realm, 'sessionStorage', { configurable: true, enumerable: true, get: () => session })

  const prototype = native.localStorage === undefined ? undefined : Object.getPrototypeOf(native.localStorage) as Storage
  if (prototype !== undefined) {
    const { clear } = prototype
    prototype.clear = function (this: Storage): void {
      if (views.has(this)) views.get(this)!.clear()
      else clear.call(this)
    }
  }

  const { indexedDB, caches } = native
  if (indexedDB?.databases !== undefined) {
    const databases = indexedDB.databases.bind(indexedDB)
    unhidden.set(indexedDB, databases)
    Object.defineProperty(indexedDB, 'databases', {
      configurable: true,
      writable: true,
      value: async () => (await databases()).filter((info) => bare(info.name ?? ''))
    })
  }
  if (caches !== undefined) {
    const keys = caches.keys.bind(caches)
    const match = caches.match?.bind(caches)
    unhidden.set(caches, keys)
    const names = async (): Promise<string[]> => (await keys()).filter(bare)
    Object.defineProperty(caches, 'keys', { configurable: true, writable: true, value: names })
    Object.defineProperty(caches, 'match', {
      configurable: true,
      writable: true,
      async value (request: RequestInfo | URL, options?: MultiCacheQueryOptions): Promise<Response | undefined> {
        if (options?.cacheName !== undefined) return await match(request, options)
        for (const name of await names()) {
          const found = await (await caches.open(name)).match(request, options)
          if (found !== undefined) return found
        }
        return undefined
      }
    })
  }
  return (area) => views.get(area)
}

/**
 * Hears `storage` ahead of the page: an event of another partition's key stops there, and one of this partition's
 * carries the key without the prefix. With no `scope` (the tab's session) every partition's event stops, and another
 * names as its `storageArea` the view `viewOf` answers for it.
 */
export function filterStorageEvents (
  realm: StorageRealm,
  scope?: { readonly prefix: string, readonly storage: Storage | undefined },
  viewOf?: (area: unknown) => Storage | undefined
): void {
  realm.addEventListener?.('storage', (event: { key: string | null, storageArea?: unknown, stopImmediatePropagation: () => void }) => {
    const { key } = event
    if (scope === undefined) {
      if (key?.startsWith(PARTITION_ROOT) === true) {
        event.stopImmediatePropagation()
        return
      }
      const view = viewOf?.(event.storageArea)
      if (view !== undefined) Object.defineProperty(event, 'storageArea', { configurable: true, get: () => view })
    } else if (key?.startsWith(scope.prefix) === true) {
      Object.defineProperty(event, 'key', { configurable: true, get: () => key.slice(scope.prefix.length) })
      if (scope.storage !== undefined) Object.defineProperty(event, 'storageArea', { configurable: true, get: () => scope.storage })
    } else event.stopImmediatePropagation()
  }, true)
}

/** Replaces the four storages of a page's realm with their partition's, named under `prefix`. */
export function installStorage (realm: StorageRealm, prefix: string): void {
  const native = nativeStorages(realm)
  const local = native.localStorage && scopedStorage(native.localStorage, prefix, Object.getPrototypeOf(native.localStorage) as object | null)
  const session = native.sessionStorage && scopedStorage(native.sessionStorage, prefix, Object.getPrototypeOf(native.sessionStorage) as object | null)
  const database = native.indexedDB && scopedIndexedDB(native.indexedDB, prefix, Object.getPrototypeOf(native.indexedDB) as object | null)
  const cache = native.caches && scopedCaches(native.caches, prefix, Object.getPrototypeOf(native.caches) as object | null)
  if (local) Object.defineProperty(realm, 'localStorage', { configurable: true, enumerable: true, get: () => local })
  if (session) Object.defineProperty(realm, 'sessionStorage', { configurable: true, enumerable: true, get: () => session })
  if (database) Object.defineProperty(realm, 'indexedDB', { configurable: true, enumerable: true, get: () => database })
  if (cache) Object.defineProperty(realm, 'caches', { configurable: true, enumerable: true, get: () => cache })
  filterStorageEvents(realm, { prefix, storage: local })
}

/** The kinds of storage `clearStorageData` names, lower case. */
export type StorageKind = 'localstorage' | 'indexdb' | 'cachestorage' | 'serviceworkers' | 'filesystem'
export const STORAGE_KINDS: readonly StorageKind[] = ['localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'filesystem']

const settled = (request: { onsuccess: unknown, onerror: unknown, onblocked?: unknown }): Promise<void> => new Promise((resolve) => {
  const done = (): void => { resolve() }
  request.onsuccess = done
  request.onerror = done
  // Deleted once the connections open on it close; they are not waited for.
  request.onblocked = done
})

/**
 * Removes the storage named `prefix...`, or, with `prefix` `''`, the tab's own: every name no partition holds. The
 * service workers and the origin private file system are the tab's, and are left for a partition.
 */
export async function clearStorage (native: NativeStorages, prefix: string, kinds: readonly StorageKind[]): Promise<void> {
  const holds = (name: string): boolean => prefix === '' ? bare(name) : name.startsWith(prefix)
  const wanted = new Set(kinds)
  if (wanted.has('localstorage')) {
    // Electron's takes the DOM storage of both kinds.
    for (const storage of [native.localStorage, native.sessionStorage]) {
      if (storage !== undefined) for (const key of keysOf(storage, '')) if (holds(key)) storage.removeItem(key)
    }
  }
  if (wanted.has('indexdb') && native.indexedDB?.databases !== undefined) {
    const names = (await databasesOf(native.indexedDB)).map((info) => info.name ?? '').filter(holds)
    await Promise.all(names.map(async (name) => { await settled(native.indexedDB!.deleteDatabase(name)) }))
  }
  if (wanted.has('cachestorage') && native.caches !== undefined) {
    await Promise.all((await cacheNamesOf(native.caches)).filter(holds).map(async (name) => await native.caches!.delete(name)))
  }
  if (prefix !== '') return
  if (wanted.has('serviceworkers')) {
    const registrations = await native.navigator?.serviceWorker?.getRegistrations?.() ?? []
    await Promise.all(registrations.map(async (registration) => await registration.unregister()))
  }
  if (wanted.has('filesystem')) {
    const root = await native.navigator?.storage?.getDirectory?.().catch(() => undefined) as (FileSystemDirectoryHandle & { keys: () => AsyncIterable<string> }) | undefined
    if (root === undefined) return
    const names: string[] = []
    for await (const name of root.keys()) names.push(name)
    await Promise.all(names.map(async (name) => { await root.removeEntry(name, { recursive: true }) }))
  }
}

export interface PartitionRun {
  /** The prefix of the partition in the folder `folder`: the same at every run for a persistent one. */
  prefix: (folder: string, persistent: boolean) => string
}

/** The prefixes of this run. The first partition without `persist:` takes the run's lock and removes what closed runs left. */
export function createPartitionRun (native: () => NativeStorages, token: () => string, report: (error: unknown) => void): PartitionRun {
  let run: string | undefined
  const sweep = async (mine: string): Promise<void> => {
    const locks = native().navigator?.locks
    const held = new Set((await locks?.query())?.held?.map((lock) => lock.name) ?? [])
    const stale = (name: string): boolean => {
      if (!name.startsWith(MEMORY_ROOT)) return false
      const other = name.slice(MEMORY_ROOT.length).split('/')[0] ?? ''
      return other !== mine && !held.has(LOCK + other)
    }
    const { localStorage, indexedDB, caches } = native()
    if (localStorage !== undefined) for (const key of keysOf(localStorage, MEMORY_ROOT)) if (stale(key)) localStorage.removeItem(key)
    for (const info of await databasesOf(indexedDB)) if (stale(info.name ?? '')) indexedDB?.deleteDatabase(info.name as string)
    for (const name of await cacheNamesOf(caches)) if (stale(name)) await caches?.delete(name)
  }
  return {
    prefix: (folder, persistent) => {
      if (persistent) return `${PARTITION_ROOT}p/${folder}/`
      if (run === undefined) {
        const mine = run = token()
        // Held until the page goes: the promise never settles.
        void native().navigator?.locks?.request(LOCK + mine, async () => await new Promise<void>(() => {}))?.catch(report)
        void sweep(mine).catch(report)
      }
      return `${MEMORY_ROOT}${run}/${folder}/`
    }
  }
}
