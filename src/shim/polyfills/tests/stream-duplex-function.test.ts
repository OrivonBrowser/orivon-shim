// `Duplex.from(fn)` and `compose(fn)` where the function answers a stream, beside Node: each case runs on `node:stream`
// and on the page's `stream`, and the two give the same chunks.

import * as nodeStream from 'node:stream'
import { describe, expect, it } from 'vitest'
import { Duplex, PassThrough, Transform, compose } from '../stream.js'

const { PassThrough: NodePassThrough, Transform: NodeTransform, Duplex: NodeDuplex } = nodeStream
// The types leave `compose` out of `node:stream`.
const nodeCompose = (nodeStream as unknown as { compose: unknown }).compose
type NodeDuplex = nodeStream.Duplex

interface Streams {
  readonly Duplex: { from: (body: never) => unknown }
  readonly PassThrough: new () => unknown
  readonly Transform: new (options: object) => unknown
  readonly compose: (...streams: never[]) => unknown
}

const sides: Array<[string, Streams]> = [
  ['node', { Duplex: NodeDuplex, PassThrough: NodePassThrough, Transform: NodeTransform, compose: nodeCompose } as unknown as Streams],
  ['page', { Duplex, PassThrough, Transform, compose } as unknown as Streams]
]

const upper = { transform (chunk: unknown, _encoding: string, callback: (error: null, data: string) => void) { callback(null, String(chunk).toUpperCase()) } }

const cases: Array<[string, (s: Streams) => unknown]> = [
  ['Duplex.from', (s) => s.Duplex.from((() => new s.PassThrough()) as never)],
  ['compose of one function', (s) => s.compose((() => new s.Transform(upper)) as never)],
  ['compose ending in a function', (s) => s.compose(new s.PassThrough() as never, (() => new s.Transform(upper)) as never)],
  ['compose starting with a function', (s) => s.compose((() => new s.Transform(upper)) as never, new s.PassThrough() as never)]
]

async function run (made: unknown): Promise<string> {
  const stream = made as NodeDuplex
  const chunks: string[] = []
  return await new Promise((resolve, reject) => {
    stream.on('data', (chunk) => chunks.push(String(chunk)))
    stream.on('error', reject)
    stream.on('end', () => { resolve(chunks.join('')) })
    stream.write('a')
    stream.end('b')
  })
}

describe('a function that answers a stream', () => {
  it.each(cases)('%s feeds it', async (_name, make) => {
    const [node, page] = await Promise.all(sides.map(async ([, streams]) => await run(make(streams))))
    expect(node).not.toBe('')
    expect(page).toBe(node)
  })

  it('Duplex.from answers that very stream', () => {
    for (const [, streams] of sides) {
      const answered = new streams.PassThrough()
      expect(streams.Duplex.from((() => answered) as never)).toBe(answered)
    }
  })
})
