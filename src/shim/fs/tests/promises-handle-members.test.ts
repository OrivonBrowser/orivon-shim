// The `FileHandle` that `fs.promises.open` returns carries the members of Node's that the package can honour over
// `orivon.fs`. The table names the ones it lacks: `readLines`, `readv`, `writev`, `utimes`, `chown`, `getAsyncId` and
// `readableWebStream` read `undefined` (a library that probes for one takes its fallback), and `createReadStream` and
// `createWriteStream` exist and refuse by name. Each is read beside the handle Node's `fs/promises` gives.

import { open as nodeOpen } from 'node:fs/promises'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }

const ABSENT = ['readLines', 'readv', 'writev', 'utimes', 'chown', 'getAsyncId', 'readableWebStream']
const REFUSED = ['createReadStream', 'createWriteStream']
const HELD = ['appendFile', 'chmod', 'close', 'datasync', 'read', 'readFile', 'stat', 'sync', 'truncate', 'write', 'writeFile']

afterEach(() => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

async function shimHandle (): Promise<Record<string, unknown>> {
  const fake = createFakeFileHandle(new Uint8Array([1, 2, 3]))
  ;(globalThis as GlobalWithOrivon).orivon = { fs: { open: async () => fake.handle } } as unknown as Orivon
  const fs = await import('../promises.js')
  return await (fs.default as unknown as { open: (path: string, flags: string) => Promise<Record<string, unknown>> }).open('f', 'r')
}

describe('the FileHandle of fs.promises.open', () => {
  it.each(ABSENT)('has no %s, where Node\'s does', async (member) => {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-handle-'))
    try {
      writeFileSync(join(dir, 'f'), 'abc')
      const real = await nodeOpen(join(dir, 'f'), 'r')
      try {
        expect(typeof (real as unknown as Record<string, unknown>)[member]).toBe('function')
      } finally {
        await real.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    const handle = await shimHandle()
    expect(handle[member]).toBeUndefined()
    expect(member in handle).toBe(false)
  })

  it.each(REFUSED)('has %s, and a call refuses by name', async (member) => {
    const handle = await shimHandle()
    expect(typeof handle[member]).toBe('function')
    expect(() => (handle[member] as () => unknown)()).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: `FileHandle#${member}` }))
  })

  it('has the rest of the members the table does not name', async () => {
    const handle = await shimHandle()
    expect(HELD.filter((member) => typeof handle[member] !== 'function')).toEqual([])
  })

  /** The own and inherited names of a Node handle and of the package's, `constructor` left out. */
  async function bothNames (): Promise<{ node: string[], shim: string[] }> {
    const dir = mkdtempSync(join(tmpdir(), 'orivon-handle-'))
    try {
      writeFileSync(join(dir, 'f'), 'abc')
      const real = await nodeOpen(join(dir, 'f'), 'r')
      try {
        const names = (target: object): string[] => {
          const found = new Set<string>()
          for (let proto: object | null = target; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
            for (const name of Object.getOwnPropertyNames(proto)) if (name !== 'constructor') found.add(name)
          }
          return [...found]
        }
        return { node: names(real), shim: names(await shimHandle()) }
      } finally {
        await real.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('lacks, of the members Node\'s carries beside its event emitter\'s, only the seven', async () => {
    const { node, shim } = await bothNames()
    const emitter = new Set(Object.getOwnPropertyNames(EventEmitter.prototype).concat(['_events', '_eventsCount', '_maxListeners']))
    expect(node.filter((name) => !shim.includes(name) && !emitter.has(name)).sort()).toEqual([...ABSENT].sort())
  })

  // FINDING: Node's FileHandle is an EventEmitter (it emits 'close'); the package's is not, so `on`, `once`, `off`,
  // `emit` and the rest of the emitter's members read `undefined`, and the table's sentence lists only the seven.
  // Remove the `.fails` when the handle is an emitter or the sentence names them.
  it.fails('lacks only the seven the table names', async () => {
    const { node, shim } = await bothNames()
    expect(node.filter((name) => !shim.includes(name)).sort()).toEqual([...ABSENT].sort())
  })
})
