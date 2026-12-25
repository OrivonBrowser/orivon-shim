// The script of the Worker that makes a waiting page's threads, run with a stand-in for the Worker it makes.

import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { THREAD_MAKER, type ToThreadMaker } from '../thread-maker.js'

interface Made { readonly url: string, readonly sent: unknown[], ended: boolean }

function maker (): { readonly made: Made[], readonly said: unknown[], readonly tell: (message: ToThreadMaker) => void } {
  const made: Made[] = []
  const said: unknown[] = []
  const self: { onmessage?: (event: { data: ToThreadMaker }) => void, postMessage: (message: unknown) => void } = { postMessage: (message) => { said.push(message) } }
  class Worker implements Made {
    readonly sent: unknown[] = []
    ended = false
    constructor (readonly url: string) { made.push(this) }
    postMessage (message: unknown): void { this.sent.push(message) }
    terminate (): void { this.ended = true }
  }
  runInNewContext(THREAD_MAKER, { self, Worker })
  return { made, said, tell: (data) => { self.onmessage?.({ data }) } }
}
const link = (): MessagePort => ({ postMessage: () => {}, close: () => {}, onmessage: null }) as unknown as MessagePort

it('starts no Worker before a thread is asked for, and from then on has the next one ready', () => {
  const { made, said, tell } = maker()
  tell({ url: 'blob:runtime' })
  expect(said).toEqual(['ready'])
  expect(made).toEqual([])
  const first = link()
  tell({ link: first })
  expect(made.map(({ url }) => url)).toEqual(['blob:runtime', 'blob:runtime'])
  first.onmessage?.({ data: { type: 'post', message: 'start' } } as MessageEvent)
  expect(made.map(({ sent }) => sent)).toEqual([['start'], []])
  const second = link()
  tell({ link: second })
  second.onmessage?.({ data: { type: 'post', message: 'start' } } as MessageEvent)
  expect(made.map(({ sent }) => sent)).toEqual([['start'], ['start'], []])
})
