// The disk that wasix-run gives a program answers as the one of the tests does: the same bytes, the same refusals.

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createRealDiskFs } from './support/real-disk-fs.js'

let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orivon-quick-disk-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const outcome = async (run: () => Promise<unknown>): Promise<unknown> => { try { return await run() } catch (error) { return (error as { code?: unknown }).code } }

it.each([false, true])('answers stat, open and the calls of an open file (quick: %s)', async (quick) => {
  writeFileSync(join(root, 'text'), 'some text')
  mkdirSync(join(root, 'folder'))
  const { orivon: { fs }, leave } = await createRealDiskFs(root, true, quick)
  expect(await fs.stat('text')).toMatchObject({ size: 9, isFile: true, isDirectory: false })
  expect(await outcome(async () => await fs.stat('nothing'))).toBe('notFound')
  expect(await outcome(async () => await fs.open('nothing', 'r'))).toBe('notFound')
  expect((await fs.stat('folder')).isDirectory).toBe(true)
  const file = await fs.open('text', 'r+')
  expect(Buffer.from(await file.read({ position: 5, length: 100 })).toString()).toBe('text')
  expect(await file.write({ position: 9, data: Buffer.from('!') })).toBe(1)
  await file.truncate(3)
  expect((await file.stat()).size).toBe(3)
  await file.close()
  expect(await outcome(async () => await file.read({ position: 0, length: 1 }))).not.toBeInstanceOf(Uint8Array)
  const end = await fs.open('text', 'a')
  await end.write({ position: 0, data: Buffer.from('+') })
  await end.close()
  expect(Buffer.from(await fs.readFile('text')).toString()).toBe('som+')
  leave()
})

it.skipIf(process.platform === 'win32')('refuses a link out of the folder, and does not wait in open for the other end of a FIFO', async () => {
  symlinkSync('/etc/hostname', join(root, 'out'))
  execFileSync('mkfifo', [join(root, 'fifo')])
  const { orivon: { fs } } = await createRealDiskFs(root, true, true)
  expect(await outcome(async () => await fs.open('out', 'r'))).toBe(await outcome(async () => await fs.stat('out')))
  const [reads, writes] = await Promise.all([fs.open('fifo', 'r'), fs.open('fifo', 'w')])
  await reads.close()
  await writes.close()
})
