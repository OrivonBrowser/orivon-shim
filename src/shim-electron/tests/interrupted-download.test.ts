// `createInterruptedDownload` against a real server and real files: the rest is asked for with `Range` and `If-Range`
// and written onto what is kept.

import { mkdtemp, readFile, rm, stat, writeFile, mkdir, open, rename, truncate, access } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DownloadDeps, DownloadItem } from '../download-item.js'
import { EventEmitter } from '../emitter.js'
import { interruptedDownload, readInterrupted, type InterruptedOptions } from '../interrupted-download.js'

const WHOLE = 'abcdefghijklmnopqrstuvwxyz'
const asked: Array<{ range: string | undefined, ifRange: string | undefined }> = []
let server: Server
let base = ''
let folder = ''

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'interrupted-'))
  server = createServer((request, response) => {
    const range = request.headers.range
    const ifRange = request.headers['if-range'] as string | undefined
    asked.push({ range, ifRange })
    if (request.url === '/gone') { response.writeHead(404).end(); return }
    const at = /^bytes=(\d+)-$/.exec(range ?? '')
    if (at !== null && ifRange === '"v1"') {
      const start = Number(at[1])
      response.writeHead(206, { 'content-range': `bytes ${start}-${WHOLE.length - 1}/${WHOLE.length}`, etag: '"v1"' }).end(WHOLE.slice(start))
      return
    }
    response.writeHead(200, { etag: '"v2"', 'content-length': String(WHOLE.length) }).end(WHOLE)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.close()
  await rm(folder, { recursive: true, force: true })
})

const deps: DownloadDeps = {
  fs: () => ({ mkdir, open, rename, rm, stat, truncate }),
  downloads: () => '/nowhere',
  report: (error) => { throw error }
}

/** The item `will-download` hands out for `options`, and the states it reports. */
async function given (options: InterruptedOptions, prevent = false) {
  const session = new EventEmitter()
  let item!: DownloadItem
  let contents: unknown
  const updated: string[] = []
  let done!: (state: string) => void
  const ended = new Promise<string>((resolve) => { done = resolve })
  session.on('will-download', (event: { preventDefault: () => void }, made: DownloadItem, from: unknown) => {
    item = made
    contents = from
    made.on('updated', (_event, state: string) => updated.push(state))
    made.on('done', (_event, state: string) => done(state))
    if (prevent) event.preventDefault()
  })
  await interruptedDownload(deps, session, readInterrupted(options, Date.now()), async (url, init) => await fetch(url, init))
  return { item, contents, updated, ended }
}

async function partial (name: string, text: string): Promise<string> {
  const path = join(folder, name)
  await writeFile(path, text)
  return path
}

describe('createInterruptedDownload', () => {
  it('hands out what it was given, and asks for nothing until resume', async () => {
    const path = await partial('a.txt', WHOLE.slice(0, 10))
    const before = asked.length
    const { item, contents } = await given({ path, urlChain: ['http://first.test/x', `${base}/a.txt`], offset: 10, length: 26, eTag: '"v1"', lastModified: 'then', mimeType: 'text/plain', startTime: 1000 })
    expect([item.getState(), item.canResume(), item.isPaused(), contents]).toEqual(['interrupted', true, false, null])
    expect(item.getURLChain()).toEqual(['http://first.test/x', `${base}/a.txt`])
    expect([item.getURL(), item.getFilename(), item.getSavePath()]).toEqual([`${base}/a.txt`, 'a.txt', path])
    expect([item.getReceivedBytes(), item.getTotalBytes(), item.getStartTime(), item.getETag(), item.getLastModifiedTime()]).toEqual([10, 26, 1000, '"v1"', 'then'])
    expect(asked.length).toBe(before)
  })

  it('asks for the rest and appends it', async () => {
    const path = await partial('b.txt', `${WHOLE.slice(0, 10)}left over`)
    const { item, updated, ended } = await given({ path, urlChain: [`${base}/b`], offset: 10, length: 26, eTag: '"v1"' })
    item.resume()
    expect(item.getState()).toBe('progressing')
    expect(await ended).toBe('completed')
    expect(asked.at(-1)).toEqual({ range: 'bytes=10-', ifRange: '"v1"' })
    expect(await readFile(path, 'utf8')).toBe(WHOLE)
    expect(updated).toContain('progressing')
    expect([item.getReceivedBytes(), item.canResume()]).toEqual([26, false])
  })

  it('starts again where the server answers 200, the file is short or nothing vouches for it', async () => {
    for (const [name, kept, options, sent] of [
      ['changed', 'XXXXXXXXXX', { eTag: '"old"' }, 'bytes=10-'],
      ['short', 'abc', { eTag: '"v1"' }, undefined],
      ['bare', 'XXXXXXXXXX', {}, undefined],
      ['weak', 'XXXXXXXXXX', { eTag: 'W/"v1"' }, undefined]
    ] as const) {
      const path = await partial(name, kept)
      const { item, ended } = await given({ path, urlChain: [`${base}/${name}`], offset: 10, length: 26, ...options })
      item.resume()
      expect(await ended, name).toBe('completed')
      expect(asked.at(-1)!.range, name).toBe(sent)
      expect(await readFile(path, 'utf8'), name).toBe(WHOLE)
      expect(item.getETag(), name).toBe('"v2"')
    }
  })

  it('stays resumable where the server refuses, and drops the file when cancelled or prevented', async () => {
    const path = await partial('gone', WHOLE.slice(0, 10))
    const { item, ended } = await given({ path, urlChain: [`${base}/gone`], offset: 10, length: 26, eTag: '"v1"' })
    item.resume()
    expect(await ended).toBe('interrupted')
    expect([item.getState(), item.canResume()]).toEqual(['interrupted', true])
    item.cancel()
    await new Promise<void>((resolve) => item.once('done', () => resolve()))
    expect(item.getState()).toBe('cancelled')
    await expect(access(path)).rejects.toThrow()

    const other = await partial('prevented', 'abc')
    const prevented = await given({ path: other, urlChain: [`${base}/p`], offset: 3, length: 26 }, true)
    expect(await prevented.ended).toBe('cancelled')
    await expect(access(other)).rejects.toThrow()
  })

  it('refuses what Electron refuses, with its words', () => {
    const good = { path: '/a', urlChain: ['http://x.test/'], offset: 0, length: 5 }
    for (const options of [{ ...good, path: '' }, { ...good, urlChain: [] }, { ...good, length: 0 }]) {
      expect(() => readInterrupted(options, 0)).toThrow('Must pass non-empty path, urlChain and length.')
    }
    expect(() => readInterrupted({ ...good, offset: 5 }, 0)).toThrow('Must pass an offset value less than length.')
    expect(readInterrupted(good, 4000).startTime).toBe(4)
  })
})
