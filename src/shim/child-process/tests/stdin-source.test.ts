// A stream given as a child's standard input: when the child's input ends.

import { PassThrough } from 'stream'
import { describe, expect, it, vi } from 'vitest'
import { readFrom } from '../stdio.js'

const fed = (source: PassThrough): ReturnType<typeof vi.fn> => {
  const end = vi.fn()
  readFrom({ kind: 'stream', stream: source }, (_data, taken) => { taken() }, end)
  return end
}
const settled = async (): Promise<void> => { await new Promise((done) => setTimeout(done, 20)) }

describe('a stream as a child\'s standard input', () => {
  it('ends the input once when the stream ends', async () => {
    const source = new PassThrough()
    const end = fed(source)
    source.end('a')
    await settled()
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('ends the input when the stream closes without ending', async () => {
    const source = new PassThrough()
    const end = fed(source)
    source.destroy()
    await settled()
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('ends the input at once when the stream is destroyed already', async () => {
    const source = new PassThrough()
    source.destroy()
    await settled()
    expect(fed(source)).toHaveBeenCalledTimes(1)
  })
})
