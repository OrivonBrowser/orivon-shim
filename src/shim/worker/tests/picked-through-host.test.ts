// A forked child run by the app's child host is given a path the page picked. The host is another realm with no table of
// that pick: its server asks the page, which answers from its own.

import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWatchingDirectoryHandle } from '../../tests/support/watching-directory-handle.js'
import type { FromWorker, ToWorker, WorkerLike } from '../protocol.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: unknown }
const channels: MessageChannel[] = []
const disposers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  for (const { port1, port2 } of channels.splice(0)) { port1.close(); port2.close() }
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

const copy = <T>(value: T): T => structuredClone(value)

/** `fs` in a child of a host of a page with a picked folder; the three realms share no module. */
async function hosted () {
  const picks = await import('../../../shim-electron/picked-paths.js')
  const folder = createWatchingDirectoryHandle()
  const path = picks.registerPickedDirectory(folder.handle)
  const { answeringPicks } = await import('../picked-link.js')
  let toHost: (message: ToWorker) => void = () => {}
  const carried: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message) => { queueMicrotask(() => { toHost(copy(message)) }) },
    terminate: () => {}
  }
  const page = answeringPicks(carried, () => ({ fs: {} }))

  vi.resetModules()
  const host = await import('../picked-link.js')
  const { serveOrivon } = await import('../orivon-server.js')
  const { createOrivonClient } = await import('../orivon-client.js')
  const link = host.picksOfThePage((message: FromWorker) => { queueMicrotask(() => { carried.onmessage?.({ data: copy(message) } as MessageEvent<FromWorker>) }) })
  toHost = (message) => { link.answer(message) }
  const channel = new MessageChannel()
  channels.push(channel)
  const server = serveOrivon(channel.port1, { fs: {} }, undefined, undefined, link.calls)
  disposers.push(async () => { await server.dispose() })

  vi.resetModules()
  ;(globalThis as GlobalWithOrivon).orivon = createOrivonClient(channel.port2)
  const fs = await import('../../fs/fs.js')
  return { fs, folder, path, page, link }
}

describe('a picked path in a child of the child host', () => {
  it('reads, writes, lists, and keeps a file open', async () => {
    const { fs, folder, path } = await hosted()
    folder.put('a', 'one')
    expect(await fs.promises.readFile(`${path}/a`, 'utf8')).toBe('one')
    await fs.promises.writeFile(`${path}/b`, 'two')
    expect([...await fs.promises.readdir(path)].sort()).toEqual(['a', 'b'])
    const handle = await fs.promises.open(`${path}/b`, 'r+')
    await handle.write(Buffer.from('T'), 0, 1, 0)
    expect((await handle.stat()).size).toBe(3)
    await handle.close()
    expect(new TextDecoder().decode(folder.bytes('b'))).toBe('Two')
    await expect(fs.promises.readFile(`${path}/none`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('hears a change by looking, since the page\'s watch does not cross', async () => {
    const { fs, folder, path } = await hosted()
    const events: string[] = []
    const watcher = fs.watch(path, (kind: string, name: string | Buffer) => { events.push(`${kind} ${String(name)}`) })
    await new Promise((resolve) => setTimeout(resolve, 100))
    folder.put('new', 'x')
    await vi.waitFor(() => { expect(events).toContain('rename new') }, { timeout: 6000 })
    watcher.close()
  }, 10_000)

  it('answers what waits once the page has gone', async () => {
    const { fs, path, link } = await hosted()
    const read = fs.promises.readdir(path)
    link.end()
    await expect(read).rejects.toThrow()
    await expect(fs.promises.readdir(path)).rejects.toThrow()
  })
})
