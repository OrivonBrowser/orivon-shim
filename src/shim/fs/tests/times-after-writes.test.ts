// The times `utimes` sets last while the file is what it was (times.ts). Every call that writes a file ends them: the
// ones of the write calls, `truncate` and the copies are checked here, each on a file whose times were set, a few
// milliseconds before the write and with a write that keeps the size, so only the host's modification time says that the
// file changed. A poll of the file (`watchFile`) hears the times a `utimes` sets, as it hears any change of the stat.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
type GlobalWithOrivon = typeof globalThis & { orivon?: Orivon }
type Fs = typeof import('../fs.js')

let disk: RealDiskFs | undefined

afterEach(async () => {
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
  await disk?.cleanup()
  disk = undefined
})

async function load (): Promise<Fs> {
  const made = await createRealDiskFs()
  disk = made
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, [SYNCHRONOUS]: { fs: made.syncFs } } as Orivon
  return await import('../fs.js')
}

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
const SET = 5_000
const callback = async (call: (done: (error: Error | null, value?: unknown) => void) => void): Promise<unknown> =>
  await new Promise((resolve, reject) => { call((error, value) => { if (error !== null) reject(error); else resolve(value) }) })

type Write = (fs: Fs) => Promise<void> | void

const WRITES: ReadonlyArray<readonly [string, Write]> = [
  ['fs.write on a descriptor of open', async (fs) => {
    const fd = await callback((done) => { fs.open('f', 'r+', done) }) as number
    await callback((done) => { fs.write(fd, 'xyz', 0, done) })
    await callback((done) => { fs.close(fd, done) })
  }],
  ['fs.writeSync on a descriptor of openSync', (fs) => {
    const fd = fs.openSync('f', 'r+')
    fs.writeSync(fd, 'xyz', 0)
    fs.closeSync(fd)
  }],
  ['fs.writeFile', async (fs) => { await callback((done) => { fs.writeFile('f', 'xyz', done) }) }],
  ['fs.writeFileSync', (fs) => { fs.writeFileSync('f', 'xyz') }],
  ['fs.promises.writeFile', async (fs) => { await fs.promises.writeFile('f', 'xyz') }],
  ['FileHandle#write', async (fs) => {
    const handle = await fs.promises.open('f', 'r+')
    await handle.write(new TextEncoder().encode('xyz'), 0, 3, 0)
    await handle.close()
  }],
  ['fs.truncate to another length and back', async (fs) => {
    await callback((done) => { fs.truncate('f', 1, done) })
    await callback((done) => { fs.truncate('f', 3, done) })
  }],
  ['fs.truncateSync to another length and back', (fs) => {
    fs.truncateSync('f', 1)
    fs.truncateSync('f', 3)
  }],
  ['fs.copyFile onto it', async (fs) => {
    fs.writeFileSync('g', 'xyz')
    await callback((done) => { fs.copyFile('g', 'f', done) })
  }],
  ['fs.copyFileSync onto it', (fs) => {
    fs.writeFileSync('g', 'xyz')
    fs.copyFileSync('g', 'f')
  }],
  ['fs.cp onto it', async (fs) => {
    fs.writeFileSync('g', 'xyz')
    await callback((done) => { fs.cp('g', 'f', done) })
  }],
  ['fs.cpSync onto it', (fs) => {
    fs.writeFileSync('g', 'xyz')
    fs.cpSync('g', 'f')
  }]
]

describe('a write ends the times that were set', () => {
  it.each(WRITES)('%s', async (_name, write) => {
    const fs = await load()
    fs.writeFileSync('f', 'abc')
    fs.utimesSync('f', SET, SET + 1)
    expect(fs.statSync('f')?.mtimeMs).toBe((SET + 1) * 1000)
    await sleep(15)
    await write(fs)
    expect(fs.statSync('f')?.size).toBe(3)
    expect(fs.statSync('f')?.mtimeMs).toBeGreaterThan(1_000_000_000_000)
  })

  it('a file read by readv and a copy made from it keep their times', async () => {
    const fs = await load()
    fs.writeFileSync('f', 'abc')
    fs.utimesSync('f', SET, SET + 1)
    const fd = fs.openSync('f', 'r')
    fs.readvSync(fd, [new Uint8Array(3)], 0)
    fs.closeSync(fd)
    await callback((done) => { fs.copyFile('f', 'copy', done) })
    expect(fs.statSync('f')?.mtimeMs).toBe((SET + 1) * 1000)
    expect(fs.statSync('copy')?.mtimeMs).toBeGreaterThan(1_000_000_000_000)
  })
})

describe('watchFile', () => {
  it('hears the times a utimes sets, as a stat answers them', async () => {
    const fs = await load()
    fs.writeFileSync('f', 'abc')
    const heard = await new Promise<{ curr: number, prev: number }>((resolve) => {
      const listener = (curr: { mtimeMs: number }, prev: { mtimeMs: number }): void => {
        if (curr.mtimeMs === (SET + 1) * 1000) {
          fs.unwatchFile('f', listener)
          resolve({ curr: curr.mtimeMs, prev: prev.mtimeMs })
        }
      }
      fs.watchFile('f', { interval: 20, persistent: false }, listener as never)
      setTimeout(() => { fs.utimesSync('f', SET, SET + 1) }, 60)
    })
    expect(heard.curr).toBe((SET + 1) * 1000)
    expect(heard.prev).toBeGreaterThan(1_000_000_000_000)
  })
})
