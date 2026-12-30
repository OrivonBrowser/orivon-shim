// The gzip copy of a program, as each kind of server gives it: `fetch` has undone the encoding the server named, and only that.

import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { programBytes } from '../site-bytes.js'

const program = new Uint8Array(100_000).map((_, at) => (at < 4 ? [0, 0x61, 0x73, 0x6d][at] as number : at * at))
const sha256 = createHash('sha256').update(program).digest('hex')
const copy = new Uint8Array(gzipSync(program))
const chunks = (bytes: Uint8Array, size: number): ReadableStream => new ReadableStream({
  start: (to) => {
    for (let at = 0; at < bytes.length; at += size) to.enqueue(bytes.slice(at, at + size))
    to.close()
  }
})

afterEach(() => { vi.unstubAllGlobals() })

it.each([
  ['as it is', copy, {}],
  ['a byte at a time at first', copy, {}, 1],
  ['packed once more, which its header says', copy, { 'content-encoding': 'gzip' }],
  ['named as an encoding, so that it is unpacked already', program, { 'content-encoding': 'gzip' }],
  ['unpacked already, with no header left to say so', program, {}]
])('is unpacked once where the server gives it %s', async (_how, body, headers, size = 5000) => {
  const asked: string[] = []
  vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return new Response(chunks(body, size), { headers }) })
  let counted = 0
  const bytes = await programBytes({ urls: ['/node.wasm'], sha256, gzip: '/node.wasm.gz', gzipOnly: true, arrived: (more) => { counted += more } }, 'node')
  expect(Buffer.from(bytes).equals(program)).toBe(true)
  expect([asked, counted]).toEqual([['/node.wasm.gz'], program.length])
})

it('is refused where the server gives nothing', async () => {
  vi.stubGlobal('fetch', async () => new Response(chunks(new Uint8Array(0), 1)))
  await expect(programBytes({ urls: ['/node.wasm'], sha256, gzip: '/node.wasm.gz', gzipOnly: true }, 'node')).rejects.toThrow('its SHA-256 differs')
})
