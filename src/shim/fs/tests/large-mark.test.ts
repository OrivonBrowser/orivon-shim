// The mark that the site holds a file over the page's cap (sync-hold.ts reads it): every way a file of the app's grows
// past the cap writes it, so that the next load waits for the helper and its first `readFileSync` answers.

import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { CAP } from './support/page-sync-agent.js'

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

async function load (channel: 'page' | 'worker'): Promise<{ fs: Fs, disk: RealDiskFs }> {
  const made = await createRealDiskFs()
  disk = made
  const { open: _open, ...pageTwin } = made.syncFs
  ;(globalThis as GlobalWithOrivon).orivon = { ...made.orivon, [SYNCHRONOUS]: { fs: channel === 'worker' ? made.syncFs : pageTwin } } as unknown as Orivon
  return { fs: await import('../fs.js'), disk: made }
}

const marked = (): boolean => existsSync(join(disk!.root, '.orivon-shim-sync', 'large'))
const half = new Uint8Array(CAP / 2 + 1)
const over = new Uint8Array(CAP + 1)

describe('a child or thread that makes a large file synchronously', () => {
  const routes: ReadonlyArray<readonly [string, (fs: Fs, root: string) => void]> = [
    ['writeFileSync', (fs) => { fs.writeFileSync('file', over) }],
    ['appendFileSync in pieces', (fs) => { fs.appendFileSync('file', half); fs.appendFileSync('file', half) }],
    ['writeSync at a position', (fs) => { const fd = fs.openSync('file', 'w'); fs.writeSync(fd, half, 0, 1, CAP); fs.closeSync(fd) }],
    ['ftruncateSync', (fs) => { const fd = fs.openSync('file', 'w'); fs.ftruncateSync(fd, CAP + 1); fs.closeSync(fd) }],
    ['truncateSync', (fs) => { fs.writeFileSync('file', 'x'); fs.truncateSync('file', CAP + 1) }],
    ['copyFileSync', (fs, root) => { writeFileSync(join(root, 'from'), over); fs.copyFileSync('from', 'file') }]
  ]
  it.each(routes)('marks the site after %s, before the call returns', async (_name, run) => {
    const { fs, disk } = await load('worker')
    run(fs, disk.root)
    // No turn of the event loop: a child may exit on its next line.
    expect(marked()).toBe(true)
  })

  it('leaves a site of small files unmarked', async () => {
    const { fs } = await load('worker')
    fs.writeFileSync('file', half)
    fs.appendFileSync('other', half)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(marked()).toBe(false)
  })
})

describe('a page that grows a file past the cap in calls that are each under it', () => {
  const routes: ReadonlyArray<readonly [string, (fs: Fs) => Promise<void>]> = [
    ['appendFile', async (fs) => { await fs.promises.appendFile('file', half); await fs.promises.appendFile('file', half) }],
    ['a stream that appends', async (fs) => {
      for (let i = 0; i < 2; i++) {
        const stream = fs.createWriteStream('file', { flags: 'a' })
        await new Promise<void>((resolve, reject) => { stream.on('error', reject).on('close', () => { resolve() }).end(half) })
      }
    }],
    ['truncate', async (fs) => { await fs.promises.writeFile('file', 'x'); await fs.promises.truncate('file', CAP + 1) }]
  ]
  it.each(routes)('marks the site after %s', async (_name, run) => {
    const { fs } = await load('page')
    await run(fs)
    await vi.waitFor(() => { expect(marked()).toBe(true) }, { timeout: 30_000 })
  })
})
