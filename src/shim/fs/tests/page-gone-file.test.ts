// A page descriptor whose file was removed, or replaced by another, goes on answering its own file.

import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPage, type Page } from './support/page-sync-agent.js'

let root: string
let page: Page | undefined

beforeEach(() => {
  root = node.mkdtempSync(join(tmpdir(), 'orivon-page-gone-'))
  vi.resetModules()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await page?.close()
  page = undefined
  node.rmSync(root, { recursive: true, force: true })
})

async function load (): Promise<typeof import('../fs.js')> {
  // The folder is on this machine's disk, and Windows refuses a rename onto an open file: the shim gets past it where it is told so.
  if (process.platform === 'win32') vi.stubGlobal('navigator', { platform: 'Win32', locks: navigator.locks })
  page = openPage(root, {})
  return await import('../fs.js')
}

const read = (fs: Awaited<ReturnType<typeof load>>, fd: number): string => {
  const out = new Uint8Array(32)
  return new TextDecoder().decode(out.subarray(0, fs.readSync(fd, out, 0, out.length, 0)))
}

describe('a file written through its handle after its name went to another', () => {
  it.each(['replaced', 'removed'] as const)('reads its own bytes once it was %s', async (how) => {
    const fs = await load()
    fs.writeFileSync('a', 'first')
    const handle = await fs.promises.open('a', 'r+')
    expect(read(fs, handle.fd)).toBe('first')
    if (how === 'removed') fs.unlinkSync('a')
    else {
      fs.writeFileSync('b', 'another file')
      fs.renameSync('b', 'a')
    }
    await handle.write(new TextEncoder().encode('F'), 0, 1, 0)
    expect(read(fs, handle.fd)).toBe('First')
    await handle.truncate(3)
    expect(read(fs, handle.fd)).toBe('Fir')
    await handle.close()
  })
})
