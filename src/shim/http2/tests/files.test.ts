// `respondWithFile` and `respondWithFD` over the shim's `fs` beside Node's over its own: the same file, offsets, checks and
// errors, seen by a client of Node's.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as nodeFs from 'node:fs'
import * as nodeHttp2 from 'node:http2'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadShim, unloadShim } from '../../fs/tests/support/shim-on-disk.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

const data = Buffer.from(Array.from({ length: 400_000 }, (_, at) => at % 251))
const folder = mkdtempSync(join(tmpdir(), 'orivon-http2-'))
type Side = { http2: any, fs: any, path: string, missing: string, directory: string }
const sides: Record<string, Side> = {}

beforeAll(async () => {
  writeFileSync(join(folder, 'file.bin'), data)
  sides.node = { http2: nodeHttp2, fs: nodeFs, path: join(folder, 'file.bin'), missing: join(folder, 'absent'), directory: folder }
  const { fs } = await loadShim()
  const orivon = (globalThis as { orivon?: { net?: unknown } }).orivon!
  ;(globalThis as { orivon?: unknown }).orivon = { ...orivon, net: { listen: listenViaRealSocket() } }
  await new Promise<void>((resolve, reject) => { fs.writeFile('file.bin', data, (error) => (error === null ? resolve() : reject(error))) })
  await new Promise<void>((resolve, reject) => { fs.mkdir('folder', (error) => (error === null ? resolve() : reject(error))) })
  sides.shim = { http2: await import('../../polyfills/http2.js'), fs, path: 'file.bin', missing: 'absent', directory: 'folder' }
})

afterAll(async () => {
  await unloadShim()
  rmSync(folder, { recursive: true, force: true })
})

async function ask (side: Side, respond: (stream: any, side: Side) => void): Promise<unknown> {
  const server = side.http2.createServer()
  const seen: unknown[] = []
  server.on('stream', (stream: any) => {
    stream.on('error', (error: any) => seen.push(['stream', error.code]))
    try { respond(stream, side) } catch (error: any) {
      seen.push(['thrown', error.code])
      stream.respond({ ':status': 500 })
      stream.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const session = nodeHttp2.connect(`http://localhost:${String(server.address().port)}`)
  const request = session.request()
  let headers: Record<string, unknown> = {}
  request.on('response', (value) => { headers = { ...value } })
  request.on('error', () => {})
  const chunks: Buffer[] = []
  request.on('data', (chunk) => chunks.push(chunk))
  await new Promise<void>((resolve) => request.on('close', resolve))
  const body = Buffer.concat(chunks)
  session.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return { status: headers[':status'], length: headers['content-length'], custom: headers['x-size'], size: body.length, tail: body.subarray(-8).toString('hex'), rst: request.rstCode, seen }
}

const CASES: Record<string, (stream: any, side: Side) => void> = {
  'a whole file': (stream, side) => stream.respondWithFile(side.path, { 'content-type': 'application/octet-stream' }),
  'a range of it, with a stat check that sets headers': (stream, side) => stream.respondWithFile(side.path, {}, {
    offset: 1000,
    length: 70_000,
    statCheck (stat: { size: number }, headers: Record<string, unknown>) { headers['x-size'] = stat.size }
  }),
  'a file that is not there': (stream, side) => stream.respondWithFile(side.missing, {}, {
    onError (error: { code: string }) {
      stream.respond({ ':status': 404 })
      stream.end(error.code)
    }
  }),
  'a directory': (stream, side) => stream.respondWithFile(side.directory, {}, {
    onError (error: { code: string }) {
      stream.respond({ ':status': 403 })
      stream.end(error.code)
    }
  }),
  'an open descriptor': (stream, side) => {
    side.fs.open(side.path, 'r', (error: unknown, fd: number) => {
      if (error !== null) throw error
      stream.on('close', () => side.fs.close(fd, () => {}))
      stream.respondWithFD(fd, {}, { offset: 10, length: 20 })
    })
  },
  'a FileHandle of fs.promises': (stream, side) => {
    void side.fs.promises.open(side.path, 'r').then((handle: any) => {
      stream.on('close', () => { void handle.close() })
      stream.respondWithFD(handle, {}, { offset: 3, length: 50 })
    })
  },
  'a status with no payload': (stream, side) => stream.respondWithFile(side.path, { ':status': 204 })
}

describe('respondWithFile and respondWithFD', () => {
  it.each(Object.entries(CASES))('answer %s as Node does', async (_name, respond) => {
    expect(await ask(sides.shim!, respond)).toEqual(await ask(sides.node!, respond))
  }, 30_000)
})
