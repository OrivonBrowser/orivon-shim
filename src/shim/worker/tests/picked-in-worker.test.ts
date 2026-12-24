// A file or folder picked in the page, opened by its path in a Worker: the Worker's own table of picks knows nothing of it,
// so `fs` there asks the page, through the server and client every other call of the Worker crosses.

import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeFileHandle } from '../../tests/support/fake-file-handle.js'
import { createWatchingDirectoryHandle } from '../../tests/support/watching-directory-handle.js'

type GlobalWithOrivon = typeof globalThis & { orivon?: unknown }
const channels: MessageChannel[] = []
const disposers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  for (const { port1, port2 } of channels.splice(0)) { port1.close(); port2.close() }
  delete (globalThis as GlobalWithOrivon).orivon
  vi.resetModules()
})

/** A page with picks, and `fs` in a Worker `depth` below it, whose realms share no module. */
async function worker (depth = 1) {
  const picks = await import('../../../shim-electron/picked-paths.js')
  const folder = createWatchingDirectoryHandle()
  const file = createFakeFileHandle(Buffer.from('a file'))
  const paths = { folder: picks.registerPickedDirectory(folder.handle), file: picks.registerPickedFile(file.handle, 'one.txt') }
  let orivon: object = { fs: {} }
  for (let level = 0; level < depth; level++) {
    // The first server is the page's own, which shares the page's table.
    if (level > 0) vi.resetModules()
    const { serveOrivon } = await import('../orivon-server.js')
    const { createOrivonClient } = await import('../orivon-client.js')
    const channel = new MessageChannel()
    channels.push(channel)
    const server = serveOrivon(channel.port1, orivon)
    disposers.push(async () => { await server.dispose() })
    orivon = createOrivonClient(channel.port2)
  }
  vi.resetModules()
  ;(globalThis as GlobalWithOrivon).orivon = orivon
  const { fs } = { fs: await import('../../fs/fs.js') }
  return { fs, folder, file, paths }
}

describe.each([1, 2])('a picked path %d Workers down', (depth) => {
  it('reads, writes, lists and renames in a picked folder', async () => {
    const { fs, folder, paths } = await worker(depth)
    folder.put('d/a', 'one')
    expect(await fs.promises.readFile(`${paths.folder}/d/a`, 'utf8')).toBe('one')
    await fs.promises.writeFile(`${paths.folder}/d/b`, 'two')
    expect([...await fs.promises.readdir(`${paths.folder}/d`)].sort()).toEqual(['a', 'b'])
    expect((await fs.promises.stat(`${paths.folder}/d/b`)).size).toBe(3)
    await fs.promises.rename(`${paths.folder}/d/b`, `${paths.folder}/d/c`)
    await fs.promises.unlink(`${paths.folder}/d/a`)
    expect([folder.has('d/a'), folder.has('d/b'), folder.has('d/c')]).toEqual([false, false, true])
    const handle = await fs.promises.open(`${paths.folder}/d/c`, 'r+')
    await handle.write(Buffer.from('T'), 0, 1, 0)
    await handle.close()
    expect(new TextDecoder().decode(folder.bytes('d/c'))).toBe('Two')
    await expect(fs.promises.readFile(`${paths.folder}/none`)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reads and writes a file picked by itself', async () => {
    const { fs, file, paths } = await worker(depth)
    expect(await fs.promises.readFile(paths.file, 'utf8')).toBe('a file')
    await fs.promises.writeFile(paths.file, 'changed')
    expect(new TextDecoder().decode(file.bytes())).toBe('changed')
  })

  it('hears a change of a picked folder through the page\'s watch', async () => {
    const { fs, folder, paths } = await worker(depth)
    const events: string[] = []
    const watcher = fs.watch(paths.folder, (kind: string, name: string | Buffer) => { events.push(`${kind} ${String(name)}`) })
    await vi.waitFor(() => { expect(folder.watched()).toEqual(['']) })
    folder.tell('content', 'gone')
    folder.tell('entry', 'x')
    await vi.waitFor(() => { expect(events).toEqual(['rename gone', 'rename x']) })
    watcher.close()
    await vi.waitFor(() => { expect(folder.watched()).toEqual([]) })
  })

  it('is ENOENT for an id no page has', async () => {
    const { fs } = await worker(depth)
    await expect(fs.promises.readFile('/orivon/picked/000000000000000000000000/x')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
