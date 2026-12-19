// The `FileHandle` that `fs.promises.open` returns carries every member of Node's, read member by member beside the handle
// Node's `fs/promises` gives: the methods are functions, `fd` is a number, and the handle is an event emitter. What each
// member does is held by the tests of that member (handle-members, handle-closed, handle-web-stream, handle-streams and
// handle-read-lines).

import { open as nodeOpen } from 'node:fs/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { withNoLinksOrivon } from '../../tests/support/link-table.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const METHODS = [
  'appendFile', 'chmod', 'chown', 'close', 'createReadStream', 'createWriteStream', 'datasync', 'getAsyncId', 'read', 'readFile',
  'readLines', 'readableWebStream', 'readv', 'stat', 'sync', 'truncate', 'utimes', 'write', 'writeFile', 'writev'
]

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

async function shimHandle (): Promise<Record<string | symbol, unknown>> {
  const fake = createFakeFileHandle(new Uint8Array([1, 2, 3]))
  ;(globalThis as GlobalWithOrivon).orivon = withNoLinksOrivon({ fs: { open: async () => fake.handle } } as unknown as Orivon)
  const fs = await import('../promises.js')
  return await (fs.default as unknown as { open: (path: string, flags: string) => Promise<Record<string | symbol, unknown>> }).open('f', 'r')
}

/** The own and inherited names of a Node handle, `constructor` left out, and the handle itself for the caller to close. */
async function nodeHandle (): Promise<{ names: string[], symbols: symbol[], close: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-handle-'))
  writeFileSync(join(dir, 'f'), 'abc')
  const real = await nodeOpen(join(dir, 'f'), 'r')
  const names = new Set<string>()
  const symbols = new Set<symbol>()
  for (let proto: object | null = real; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
    for (const name of Object.getOwnPropertyNames(proto)) if (name !== 'constructor') names.add(name)
    for (const symbol of Object.getOwnPropertySymbols(proto)) symbols.add(symbol)
  }
  return { names: [...names], symbols: [...symbols], close: async () => { await real.close(); rmSync(dir, { recursive: true, force: true }) } }
}

describe('the FileHandle of fs.promises.open', () => {
  it.each(METHODS)('has %s as a function, where Node\'s does', async (member) => {
    const node = await nodeHandle()
    try {
      expect(node.names).toContain(member)
    } finally {
      await node.close()
    }
    const handle = await shimHandle()
    expect(typeof handle[member]).toBe('function')
    expect(member in handle).toBe(true)
  })

  it('has every member Node\'s carries beside its event emitter\'s, and no member of Node\'s is left out of the list above', async () => {
    const node = await nodeHandle()
    const shim = await shimHandle()
    try {
      const emitter = new Set(Object.getOwnPropertyNames(EventEmitter.prototype).concat(['_events', '_eventsCount', '_maxListeners']))
      const carried = node.names.filter((name) => !emitter.has(name))
      expect(carried.filter((name) => !(name in shim))).toEqual([])
      expect(carried.filter((name) => name !== 'fd' && !METHODS.includes(name))).toEqual([])
      expect(typeof shim.fd).toBe('number')
      expect(node.symbols.map(String)).toContain('Symbol(Symbol.asyncDispose)')
      expect(typeof shim[Symbol.asyncDispose]).toBe('function')
    } finally {
      await node.close()
    }
  })

  it('is an event emitter that has Node\'s own names', async () => {
    const node = await nodeHandle()
    const shim = await shimHandle()
    try {
      const emitter = Object.getOwnPropertyNames(EventEmitter.prototype).filter((name) => name !== 'constructor')
      expect(emitter.filter((name) => !node.names.includes(name))).toEqual([])
      expect(emitter.filter((name) => !(name in shim))).toEqual([])
    } finally {
      await node.close()
    }
  })

  it('keeps close as an own property, as Node\'s does, so it works taken off the handle', async () => {
    const shim = await shimHandle()
    expect(Object.getOwnPropertyNames(shim)).toContain('close')
    const { close } = shim as { close: () => Promise<void> }
    await expect(close()).resolves.toBeUndefined()
    expect(shim.fd).toBe(-1)
  })
})
