// The four storages a page's origin has, in memory: what a partition's prefixed view of them reads and writes.

export function fakeStorage (entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries))
  class Storage {
    get length (): number { return map.size }
    key (at: number): string | null { return [...map.keys()][at] ?? null }
    getItem (key: string): string | null { return map.get(key) ?? null }
    setItem (key: string, value: string): void { map.set(key, String(value)) }
    removeItem (key: string): void { map.delete(key) }
    clear (): void { map.clear() }
  }
  return new Storage() as unknown as globalThis.Storage
}

export function fakeDatabases (names: string[] = []): IDBFactory & { readonly names: Set<string> } {
  const held = new Set(names)
  const request = (result: unknown): Record<string, any> => {
    const made = Object.assign(new EventTarget(), { result }) as unknown as Record<string, any>
    queueMicrotask(() => {
      made.dispatchEvent(new Event('success'))
      made.onsuccess?.()
    })
    return made
  }
  return {
    names: held,
    open: (name: string) => { held.add(name); return request(Object.create({ get name () { return name } })) },
    deleteDatabase: (name: string) => { held.delete(name); return request(undefined) },
    databases: async () => [...held].map((name) => ({ name, version: 1 })),
    cmp: () => 0
  } as unknown as IDBFactory & { readonly names: Set<string> }
}

export function fakeCaches (names: string[] = []): CacheStorage & { readonly names: Set<string> } {
  const held = new Map(names.map((name) => [name, new Map<string, Response>()]))
  return {
    get names () { return new Set(held.keys()) },
    open: async (name: string) => {
      if (!held.has(name)) held.set(name, new Map())
      const entries = held.get(name)!
      return { put: async (url: string, response: Response) => { entries.set(url, response) }, match: async (url: string) => entries.get(url) }
    },
    has: async (name: string) => held.has(name),
    delete: async (name: string) => held.delete(name),
    keys: async () => [...held.keys()],
    match: async () => undefined
  } as unknown as CacheStorage & { readonly names: Set<string> }
}
