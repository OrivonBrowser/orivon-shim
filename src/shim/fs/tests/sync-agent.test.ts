// The page's synchronous calls past the channel's cap, beside Node: through the helper once it is up, and by a posted
// write before it is.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAP, openPage, WALK, type Page } from './support/page-sync-agent.js'

let root: string
let page: Page | undefined

// The compile is paid here, which a loaded machine takes longer over than one test may.
beforeAll(async () => { await import('../fs.js'); vi.resetModules() }, 240_000)

beforeEach(() => {
  root = node.mkdtempSync(join(tmpdir(), 'orivon-sync-agent-'))
  vi.resetModules()
})

afterEach(async () => {
  await page?.close()
  page = undefined
  node.rmSync(root, { recursive: true, force: true })
})

async function load (helper: boolean): Promise<typeof import('../fs.js')> {
  page = openPage(root)
  const fs = await import('../fs.js')
  const agent = await import('../sync-agent.js')
  if (helper) {
    agent.startSyncAgent(page.create)
    await agent.syncAgentReady()
  }
  return fs
}

const bytes = (length: number): Buffer => {
  const out = Buffer.alloc(length)
  for (let i = 0; i < length; i += 4093) out[i] = i % 251
  return out
}
const onDisk = (name: string): Buffer => node.readFileSync(join(root, name))

const SIZES = [0, CAP, CAP + 1, 50 * 1024 * 1024]

describe('with the helper up', () => {
  it.each(SIZES)('writes and reads %i bytes as Node does', async (size) => {
    const fs = await load(true)
    const data = bytes(size)
    fs.writeFileSync('file', data)
    expect(onDisk('file').equals(data)).toBe(true)
    expect(Buffer.from(fs.readFileSync('file') as Uint8Array).equals(data)).toBe(true)
  })

  it('copies, truncates and cp-s a file over the cap', async () => {
    const fs = await load(true)
    const data = bytes(3 * CAP + 7)
    node.writeFileSync(join(root, 'src'), data)
    fs.copyFileSync('src', 'copy')
    fs.cpSync('src', 'cp')
    fs.truncateSync('copy', CAP + 5)
    fs.truncateSync('cp', data.length + 3)
    expect(onDisk('copy').equals(data.subarray(0, CAP + 5))).toBe(true)
    expect(onDisk('cp').equals(Buffer.concat([data, Buffer.alloc(3)]))).toBe(true)
  })

  it('removes a tree the browser will not walk in one call', async () => {
    const fs = await load(true)
    node.mkdirSync(join(root, 'tree'))
    for (let i = 0; i < WALK * 2; i++) node.writeFileSync(join(root, 'tree', String(i)), 'x')
    fs.rmSync('tree', { recursive: true })
    expect(node.existsSync(join(root, 'tree'))).toBe(false)
  })

  it('throws the helper\'s own failure as Node words it', async () => {
    const fs = await load(true)
    node.mkdirSync(join(root, 'folder'))
    expect(() => fs.writeFileSync('folder', bytes(CAP + 1))).toThrow(expect.objectContaining({ code: 'EISDIR' }))
    expect(() => fs.writeFileSync('missing/file', bytes(CAP + 1))).toThrow(expect.objectContaining({ code: 'ENOENT' }))
  })

  it('removes the folders of helpers that are gone', async () => {
    node.mkdirSync(join(root, '.orivon-shim-sync', 'gone'), { recursive: true })
    node.writeFileSync(join(root, '.orivon-shim-sync', 'large'), '')
    await load(true)
    await vi.waitFor(() => { expect(node.readdirSync(join(root, '.orivon-shim-sync'))).not.toContain('gone') })
    // The mark that the site holds a file over the cap is no helper's folder.
    expect(node.existsSync(join(root, '.orivon-shim-sync', 'large'))).toBe(true)
  })

  it('gives up on a helper that stops answering', async () => {
    const fs = await load(true)
    node.writeFileSync(join(root, 'file'), bytes(CAP + 1))
    await page!.close()
    const holder = globalThis as unknown as Record<string, unknown>
    // The page's own calls go on; only the helper is gone.
    page = openPage(root)
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => { now += 5000; return now })
    expect(() => fs.readFileSync('file')).toThrow(expect.objectContaining({ code: 'EIO' }))
    clock.mockRestore()
    expect(holder['orivon']).toBeDefined()
  })
})

describe('before the helper is up', () => {
  it.each(SIZES)('writes %i bytes by a posted write, and leaves no temporary file', async (size) => {
    const fs = await load(false)
    const data = bytes(size)
    fs.writeFileSync('file', data)
    expect(onDisk('file').equals(data)).toBe(true)
    // Beside the file is the shim's own index of the root's names (root-index.ts).
    expect(node.readdirSync(root).filter((name) => name !== '.orivon-shim-root')).toEqual(['file'])
  })

  it('reports a missing folder and a folder in the way as Node does, touching nothing', async () => {
    const fs = await load(false)
    node.mkdirSync(join(root, 'folder'))
    expect(() => fs.writeFileSync('missing/file', bytes(CAP + 1))).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    expect(() => fs.writeFileSync('folder', bytes(CAP + 1))).toThrow(expect.objectContaining({ code: 'EISDIR' }))
    expect(node.readdirSync(root)).toEqual(['folder'])
  })

  it('refuses a read over the cap, as the page\'s channel does', async () => {
    const fs = await load(false)
    node.writeFileSync(join(root, 'file'), bytes(CAP + 1))
    // As on a page's main thread, which may not wait.
    const wait = vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
    expect(() => fs.readFileSync('file')).toThrow(expect.objectContaining({ code: 'limit' }))
    wait.mockRestore()
  })
})

describe('a helper that fails', () => {
  const worker = (): { made: Array<{ onmessage: ((event: MessageEvent) => void) | null }>, create: () => never } => {
    const made: Array<{ onmessage: ((event: MessageEvent) => void) | null }> = []
    const create = (): never => {
      const one = { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
      made.push(one)
      return one as never
    }
    return { made, create }
  }

  it('lets the wait go on where its first file call is refused', async () => {
    node.writeFileSync(join(root, '.orivon-shim-sync'), 'a file where its folder goes')
    node.writeFileSync(join(root, 'there'), '')
    page = openPage(root)
    const agent = await import('../sync-agent.js')
    agent.startSyncAgent(page.create)
    await agent.syncAgentReady()
    expect((await import('../fs.js')).existsSync('there')).toBe(true)
  }, 8_000)

  it('lets the wait go on where it says nothing, and is not forked again', async () => {
    const agent = await import('../sync-agent.js')
    const { made, create } = worker()
    vi.useFakeTimers()
    try {
      agent.startSyncAgent(create)
      let settled = false
      void agent.syncAgentReady().then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(settled).toBe(true)
      agent.startSyncAgent()
      expect(made).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  }, 60_000)

  it('is replaced at the next call where it ended after it was up', async () => {
    const agent = await import('../sync-agent.js')
    const { made, create } = worker()
    agent.startSyncAgent(create)
    made[0]!.onmessage!({ data: { type: 'ipc', message: { ready: true } } } as MessageEvent)
    await agent.syncAgentReady()
    made[0]!.onmessage!({ data: { type: 'exit', code: 1 } } as MessageEvent)
    agent.startSyncAgent()
    expect(made).toHaveLength(2)
  }, 60_000)
})
