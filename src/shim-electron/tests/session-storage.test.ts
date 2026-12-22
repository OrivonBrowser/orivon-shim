// A partition's browser storage is the site's under a prefix on every name; the tab's session keeps the plain names,
// which is where what a published app wrote before partitions had storage of their own is.

import { describe, expect, it } from 'vitest'
import {
  PARTITION_ROOT, clearStorage, createPartitionRun, filterStorageEvents, hidePartitions, installStorage, scopedStorage, STORAGE_KINDS
} from '../session-storage.js'
import { fakeCaches, fakeDatabases, fakeStorage } from './support/fake-storage.js'

const PREFIX = `${PARTITION_ROOT}p/work/`

describe('a partition\'s localStorage', () => {
  it('reads, writes, lists and clears its own keys, by method and by property, and leaves the others', () => {
    const real = fakeStorage({ plain: '1', [`${PARTITION_ROOT}p/other/theirs`]: '2' })
    const scoped = scopedStorage(real, PREFIX, Object.getPrototypeOf(real) as object) as Storage & Record<string, unknown>
    expect([scoped.length, scoped.getItem('plain'), scoped.plain, 'plain' in scoped]).toEqual([0, null, undefined, false])
    scoped.setItem('a', '3')
    scoped.b = 4
    expect([scoped.a, scoped.getItem('b'), scoped.length, scoped.key(0), Object.keys(scoped), JSON.stringify(scoped)])
      .toEqual(['3', '4', 2, 'a', ['a', 'b'], '{"a":"3","b":"4"}'])
    expect(real.getItem(`${PREFIX}b`)).toBe('4')
    expect(scoped instanceof (real.constructor as new () => unknown)).toBe(true)
    delete scoped.a
    expect(Object.keys(scoped)).toEqual(['b'])
    scoped.clear()
    expect([scoped.length, real.length, real.getItem('plain')]).toEqual([0, 2, '1'])
  })

  it('is what the page\'s realm answers once installed, its indexedDB and caches with it', async () => {
    const real = fakeStorage({ plain: '1' })
    const databases = fakeDatabases(['app'])
    const caches = fakeCaches(['shell'])
    const realm: Record<string, any> = { localStorage: real, sessionStorage: fakeStorage(), indexedDB: databases, caches }
    installStorage(realm, PREFIX)
    expect(realm.localStorage.getItem('plain')).toBeNull()
    const request = realm.indexedDB.open('app')
    await new Promise((resolve) => { request.onsuccess = resolve })
    expect([request.result.name, [...databases.names]]).toEqual(['app', ['app', `${PREFIX}app`]])
    await expect(realm.indexedDB.databases()).resolves.toMatchObject([{ name: 'app' }])
    await (await realm.caches.open('v1')).put('/a', new Response('mine'))
    await expect(realm.caches.keys()).resolves.toEqual(['v1'])
    await expect(realm.caches.match('/a').then(async (found: Response) => await found.text())).resolves.toBe('mine')
    expect([...caches.names]).toEqual(['shell', `${PREFIX}v1`])
  })
})

describe('storage events', () => {
  const heard = (scope: { prefix: string, storage: Storage | undefined } | undefined, key: string | null) => {
    let filter = (_event: object): void => {}
    filterStorageEvents({ addEventListener: (_: string, run: (event: object) => void) => { filter = run } }, scope)
    let stopped = false
    const event = { key, stopImmediatePropagation: () => { stopped = true } }
    filter(event)
    return stopped ? 'stopped' : event.key
  }

  it('a partition hears its own keys without the prefix and no other; the tab hears none of a partition\'s', () => {
    const scope = { prefix: PREFIX, storage: undefined }
    expect([heard(scope, `${PREFIX}a`), heard(scope, 'a'), heard(scope, null)]).toEqual(['a', 'stopped', 'stopped'])
    expect([heard(undefined, `${PREFIX}a`), heard(undefined, 'a'), heard(undefined, null)]).toEqual(['stopped', 'a', null])
  })
})

describe('clearStorage', () => {
  const origin = () => {
    const localStorage = fakeStorage({ plain: '1', [`${PREFIX}mine`]: '2' })
    const indexedDB = fakeDatabases(['app', `${PREFIX}app`])
    const caches = fakeCaches(['shell', `${PREFIX}shell`])
    return { localStorage, indexedDB, caches, sessionStorage: fakeStorage({ step: '1', [`${PREFIX}step`]: '2' }), navigator: undefined }
  }

  it('of the tab\'s session removes every plain name and no partition\'s', async () => {
    const native = origin()
    await clearStorage(native, '', STORAGE_KINDS)
    expect([native.localStorage.length, native.localStorage.getItem(`${PREFIX}mine`), [...native.indexedDB.names], [...native.caches.names]])
      .toEqual([1, '2', [`${PREFIX}app`], [`${PREFIX}shell`]])
    expect([native.sessionStorage.getItem('step'), native.sessionStorage.length]).toEqual([null, 1])
  })

  it('of a partition removes its names alone, and only of the kinds named', async () => {
    const native = origin()
    await clearStorage(native, PREFIX, ['localstorage'])
    expect([native.localStorage.getItem('plain'), native.localStorage.length, native.indexedDB.names.size]).toEqual(['1', 1, 2])
  })
})

describe('a run\'s partitions', () => {
  it('a persistent one is named the same at every run; one kept in memory starts empty and what a closed run left goes', async () => {
    const left = `${PARTITION_ROOT}m/old/mem/key`
    const open = `${PARTITION_ROOT}m/other/mem/key`
    const localStorage = fakeStorage({ [left]: '1', [open]: '2', plain: '3' })
    const navigator = { locks: { query: async () => ({ held: [{ name: 'orivon-partition-run:other' }] }), request: async () => {} } }
    const run = createPartitionRun(() => ({ localStorage, sessionStorage: undefined, indexedDB: undefined, caches: undefined, navigator: navigator as unknown as Navigator }), () => 'new', () => {})
    expect([run.prefix('work', true), run.prefix('mem', false), run.prefix('mem', false)])
      .toEqual([`${PARTITION_ROOT}p/work/`, `${PARTITION_ROOT}m/new/mem/`, `${PARTITION_ROOT}m/new/mem/`])
    await new Promise((resolve) => { setImmediate(resolve) })
    expect([localStorage.getItem(left), localStorage.getItem(open), localStorage.getItem('plain')]).toEqual([null, '2', '3'])
  })
})

describe('hidePartitions', () => {
  it('leaves the partitions\' caches out of keys and match, and clearing a partition still finds them', async () => {
    const caches = fakeCaches(['shell', `${PREFIX}v1`])
    const native = { localStorage: undefined, sessionStorage: undefined, indexedDB: undefined, caches, navigator: undefined }
    await (await caches.open(`${PREFIX}v1`)).put('/a', new Response('theirs'))
    hidePartitions({}, native)
    await expect(caches.keys()).resolves.toEqual(['shell'])
    await expect(caches.match('/a')).resolves.toBeUndefined()
    await clearStorage(native, PREFIX, ['cachestorage'])
    expect([...caches.names]).toEqual(['shell'])
  })

  it('gives a storage event of a plain key the view as its storageArea', () => {
    const real = fakeStorage()
    const realm: Record<string, any> = {}
    const viewOf = hidePartitions(realm, { localStorage: real, sessionStorage: undefined, indexedDB: undefined, caches: undefined, navigator: undefined })
    let filter = (_event: object): void => {}
    filterStorageEvents({ addEventListener: (_: string, run: (event: object) => void) => { filter = run } }, undefined, viewOf)
    const event = { key: 'a', storageArea: real, stopImmediatePropagation: () => {} }
    filter(event)
    expect(event.storageArea).toBe(realm.localStorage)
  })
})
