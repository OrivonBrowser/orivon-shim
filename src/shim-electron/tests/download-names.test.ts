// A download the app gave no save path goes into the folder of `session.setDownloadPath` under a name nothing there
// has; a path the app set itself is written as it says.

import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { download, type DownloadFs, type DownloadItem } from '../download-item.js'
import { EventEmitter } from '../emitter.js'

const fs: DownloadFs = { mkdir, open, rename, rm, stat, truncate }

/** Named as a page names it, with `/` on every system; Windows takes that spelling too. */
let folder = ''
beforeEach(async () => { folder = (await mkdtemp(join(tmpdir(), 'names-'))).replaceAll(sep, '/') })
afterEach(async () => { await rm(folder, { recursive: true, force: true }) })

async function save (text: string, listen?: (item: DownloadItem) => void, answer = async (): Promise<Response> => new Response(text), disk: DownloadFs = fs, report = (error: unknown): void => { throw error }): Promise<DownloadItem> {
  const session = new EventEmitter()
  let given: DownloadItem | undefined
  session.on('will-download', (_event: unknown, item: DownloadItem) => { given = item; listen?.(item) })
  await download({ fs: () => disk, downloads: () => '/elsewhere', report }, session, null,
    { url: 'https://app.example/report.txt', userGesture: false, open: answer, document: () => undefined, folder })
  return given!
}

const held = async (): Promise<Record<string, string>> => Object.fromEntries(await Promise.all(
  (await readdir(folder)).sort().map(async (name) => [name, await readFile(join(folder, name), 'utf8')] as const)))

describe('a download into the download folder', () => {
  it('leaves a file of the same name as it is, and takes the next free name', async () => {
    await writeFile(join(folder, 'report.txt'), 'mine')
    const item = await save('first')
    await save('second')
    expect(await held()).toEqual({ 'report (1).txt': 'first', 'report (2).txt': 'second', 'report.txt': 'mine' })
    expect([item.getSavePath(), item.getFilename(), item.getState()]).toEqual([`${folder}/report (1).txt`, 'report.txt', 'completed'])
  })

  it('keeps two downloads of one name under way at once apart', async () => {
    await Promise.all([save('one'), save('two')])
    expect(Object.values(await held()).sort()).toEqual(['one', 'two'])
    expect(Object.keys(await held())).toEqual(['report (1).txt', 'report.txt'])
  })

  it('takes another name where one appears while it is under way', async () => {
    await save('got', (item) => { item.once('updated', () => {}) }, async () => new Response(new ReadableStream({
      async pull (controller) {
        await writeFile(join(folder, 'report.txt'), 'made meanwhile')
        controller.enqueue(new TextEncoder().encode('got'))
        controller.close()
      }
    })))
    expect(await held()).toEqual({ 'report (1).txt': 'got', 'report.txt': 'made meanwhile' })
  })

  it('frees the name of one that was cancelled', async () => {
    await save('gone', (item) => { item.on('updated', () => { item.cancel() }) })
    await save('kept')
    expect(await held()).toEqual({ 'report.txt': 'kept' })
  })

  it('writes on where a write took only some of the bytes, and ends interrupted where no more fit', async () => {
    /** Files that take `each` bytes a write, `room` bytes in all. */
    const disk = (room: number, each: number): DownloadFs => ({
      ...fs,
      open: async (path, flags) => {
        const file = await open(path, flags)
        return {
          write: async (data: Uint8Array) => {
            const taken = Math.min(each, room, data.length)
            room -= taken
            return taken === 0 ? { bytesWritten: 0 } : await file.write(data.subarray(0, taken))
          },
          close: async () => { await file.close() }
        }
      }
    })
    await save('in pieces', undefined, undefined, disk(100, 2))
    expect(await held()).toEqual({ 'report.txt': 'in pieces' })
    const failed: unknown[] = []
    const item = await save('does not fit', undefined, undefined, disk(6, 6), (error) => { failed.push(error) })
    expect(item.getState()).toBe('interrupted')
    expect(failed).toEqual([expect.objectContaining({ code: 'ENOSPC' })])
    expect(Object.keys(await held())).not.toContain('report (1).txt')
  })

  it('writes over the file at a save path the app set itself', async () => {
    await writeFile(join(folder, 'mine.txt'), 'before')
    await save('after', (item) => { item.setSavePath(`${folder}/mine.txt`) })
    expect(await held()).toEqual({ 'mine.txt': 'after' })
  })
})
