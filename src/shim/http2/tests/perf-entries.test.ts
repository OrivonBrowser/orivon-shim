// The `http2` entries of `perf_hooks`, beside Node's: the same entries, with the same counts, for the same exchange.

import { once } from 'node:events'
import * as nodeHttp2 from 'node:http2'
import { beforeAll, describe, expect, it } from 'vitest'
import { PerformanceObserver } from '../../polyfills/perf-hooks.js'
import * as shim from '../../polyfills/http2.js'
import { connectViaRealSocket } from '../../tests/support/real-tcp-connect.js'
import { listenViaRealSocket } from '../../tests/support/real-tcp-listen.js'

beforeAll(() => {
  ;(globalThis as { orivon?: unknown }).orivon = { net: { connect: connectViaRealSocket(), listen: listenViaRealSocket() } }
})

const COUNTS = ['streamCount', 'maxConcurrentStreams', 'framesReceived', 'framesSent', 'bytesRead', 'bytesWritten', 'id']

/** One request with a body each way, after a ping, and the entries both ends recorded. */
async function entriesOf (module: any): Promise<string[]> {
  const seen: string[] = []
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as any[]) {
      const counts = COUNTS.filter((key) => key in entry.detail).map((key) => `${key}=${String(entry.detail[key])}`)
      const mirrored = Object.keys(entry.detail).every((key) => entry[key] === entry.detail[key])
      const timed = Object.keys(entry.detail).filter((key) => key !== 'type' && key !== 'timeToFirstByte').every((key) => entry.detail[key] >= 0)
      seen.push([entry.name, entry.entryType, entry.detail.type ?? '', Object.keys(entry.detail).sort().join(' '), ...counts, mirrored, timed, entry.duration > 0].join(' '))
    }
  })
  observer.observe({ type: 'http2' })
  const server = module.createServer()
  server.on('stream', (stream: any) => { stream.resume(); stream.on('end', () => { stream.respond(); stream.end(Buffer.alloc(1000)) }) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const session = module.connect(`http://127.0.0.1:${String(server.address().port)}`)
  await new Promise<void>((resolve) => { session.ping(() => resolve()) })
  const stream = session.request({ ':method': 'POST' })
  const closed = once(stream, 'close')
  stream.resume()
  stream.end(Buffer.alloc(500))
  await closed
  session.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await new Promise<void>((resolve) => setTimeout(resolve, 100))
  observer.disconnect()
  return seen.sort()
}

describe('perf_hooks http2 entries', () => {
  it('are one global class that lists the type', () => {
    expect(PerformanceObserver).toBe(globalThis.PerformanceObserver)
    expect(PerformanceObserver.supportedEntryTypes).toContain('http2')
  })

  // The counts of Node's own side are the host's sockets'.
  it.skipIf(process.platform === 'darwin')('match Node for a session and a stream on each end', async () => {
    const expected = await entriesOf(nodeHttp2)
    expect(expected).toHaveLength(4)
    expect(await entriesOf(shim)).toEqual(expected)
  })
})
