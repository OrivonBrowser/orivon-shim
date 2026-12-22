// `chrome.storage.local`: one JSON object per extension, kept in a file of the app's private folder, and the
// `onChanged` it gives every context of the extension.

import type { ExtensionFiles } from './manifest.js'

export interface ExtensionStore {
  readonly get: (keys?: unknown) => Record<string, unknown>
  readonly set: (items: Record<string, unknown>) => void
  readonly remove: (keys: unknown) => void
  readonly clear: () => void
  readonly bytesInUse: (keys?: unknown) => number
  /** Called with `{ key: { oldValue, newValue } }` after a write that changed something. */
  readonly onChange: (listener: (changes: Record<string, { oldValue?: unknown, newValue?: unknown }>) => void) => () => void
}

export interface StoreFile {
  readonly read: () => string | undefined
  readonly write: (text: string) => void
}

const names = (keys: unknown): string[] => typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys.map(String) : Object.keys(Object(keys))

export function createStore (file: StoreFile): ExtensionStore {
  let data: Record<string, unknown> | undefined
  const listeners = new Set<(changes: Record<string, { oldValue?: unknown, newValue?: unknown }>) => void>()
  const load = (): Record<string, unknown> => {
    if (data === undefined) {
      try { data = JSON.parse(file.read() ?? '{}') as Record<string, unknown> } catch { data = {} }
    }
    return data
  }
  const change = (write: (into: Record<string, unknown>) => void): void => {
    const before = { ...load() }
    const after = { ...before }
    write(after)
    const changes: Record<string, { oldValue?: unknown, newValue?: unknown }> = {}
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
      changes[key] = { ...key in before ? { oldValue: before[key] } : {}, ...key in after ? { newValue: after[key] } : {} }
    }
    data = after
    if (Object.keys(changes).length === 0) return
    file.write(JSON.stringify(after))
    for (const listener of listeners) listener(changes)
  }
  return {
    get (keys) {
      const all = load()
      if (keys === null || keys === undefined) return { ...all }
      const given = typeof keys === 'object' && !Array.isArray(keys) ? keys as Record<string, unknown> : undefined
      const out: Record<string, unknown> = {}
      for (const key of names(keys)) {
        if (key in all) out[key] = all[key]
        else if (given !== undefined) out[key] = given[key]
      }
      return out
    },
    set: (items) => { change((into) => { for (const [key, value] of Object.entries(Object(items))) if (value !== undefined) into[key] = JSON.parse(JSON.stringify(value)) }) },
    remove: (keys) => { change((into) => { for (const key of names(keys)) delete into[key] }) },
    clear: () => { change((into) => { for (const key of Object.keys(into)) delete into[key] }) },
    bytesInUse (keys) {
      const all = load()
      return (keys === null || keys === undefined ? Object.keys(all) : names(keys))
        .reduce((sum, key) => key in all ? sum + new TextEncoder().encode(key + JSON.stringify(all[key])).length : sum, 0)
    },
    onChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  }
}

/** The store file of extension `id` under `folder`, read and written through the realm's files. */
export function storeFile (files: Pick<ExtensionFiles, 'read'> & { readonly write: (path: string, text: string) => void }, folder: () => string, id: string): StoreFile {
  const path = (): string => `${folder()}/Extension Settings/${id}.json`
  return { read: () => files.read(path()), write: (text) => { files.write(path(), text) } }
}
