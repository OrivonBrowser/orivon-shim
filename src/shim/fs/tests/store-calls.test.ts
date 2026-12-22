// What the store of links, times and modes (fs/records.ts, fs/links.ts) costs an app that never uses it: the orivon.fs
// calls of a plain write, read and stat, and of the calls a writer of temporary files makes. Only the first call of a realm
// lists the store's folder.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

describe('an app that uses no link, mode or time', () => {
  it('pays no call for the store beyond its first listing', async () => {
    const made = await createRealDiskFs()
    disk = made
    let calls: string[] = []
    const counted = Object.fromEntries(Object.entries(made.orivon.fs).map(([name, member]) => [
      name,
      typeof member === 'function'
        ? (...args: unknown[]) => {
          // The index of the root's names (root-index.ts) is the listing's, not the store's.
          if (!String(args[0]).startsWith('.orivon-shim-root')) calls.push(name)
          return (member as (...a: unknown[]) => unknown)(...args)
        }
        : member
    ]))
    ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, fs: counted } as unknown as Orivon
    const fs = (await import('../fs.js')).promises
    const seen: Record<string, string> = {}
    const measure = async (name: string, run: () => Promise<unknown>): Promise<void> => {
      calls = []
      await run()
      seen[name] = calls.join(' ')
    }
    await measure('first stat', async () => await fs.stat('.'))
    await measure('writeFile', async () => await fs.writeFile('a.txt', 'hello'))
    await measure('readFile', async () => await fs.readFile('a.txt'))
    await measure('stat', async () => await fs.stat('a.txt'))
    await measure('writeFile default mode', async () => await fs.writeFile('b.txt', 'x', { mode: 0o666 }))
    await measure('chmod default', async () => await fs.chmod('a.txt', 0o644))
    await measure('mkdir', async () => await fs.mkdir('d'))
    await measure('rename', async () => await fs.rename('a.txt', 'd/a.txt'))
    await measure('rm', async () => await fs.rm('d', { recursive: true }))
    expect(seen).toEqual({
      'first stat': '',
      writeFile: 'readdir writeFile',
      readFile: 'readFile',
      stat: 'stat',
      'writeFile default mode': 'writeFile',
      'chmod default': 'stat',
      mkdir: 'mkdir',
      rename: 'rename',
      rm: 'rm'
    })
  })
})
