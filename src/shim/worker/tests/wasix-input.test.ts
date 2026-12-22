// A WASIX program's standard input over the pipe its parent fills, as the kernel's stdin and terminal read it.

import { describe, expect, it, vi, type Mock } from 'vitest'
import { PIPE_BYTES, PipeReader, PipeWriter } from '../stdin-pipe.js'
import { PipeInput } from '../wasix-input.js'

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const text = (data: Uint8Array): string => new TextDecoder().decode(data)

function piped (): { pipe: PipeWriter, input: PipeInput, heard: Mock<() => void> } {
  const pipe = new PipeWriter()
  return { pipe, input: new PipeInput(new PipeReader(pipe.buffer)), heard: vi.fn<() => void>() }
}

describe('the input of a WASIX program over the pipe', () => {
  it('says what waits, takes at most what is asked for, and takes nothing where nothing waits', () => {
    const { pipe, input } = piped()
    expect([input.available, input.ended, input.take(8).length]).toEqual([0, false, 0])
    pipe.write(bytes('hello'))
    expect([input.available, input.ended]).toEqual([5, false])
    expect(text(input.take(2))).toBe('he')
    expect(input.available).toBe(3)
    pipe.end()
    expect(input.ended).toBe(true)
    expect(text(input.take(8))).toBe('llo')
    expect(input.take(8)).toHaveLength(0)
  })

  it('tells a listener of what was written before it listened, of each write after, and of the end', async () => {
    const { pipe, input, heard } = piped()
    pipe.write(bytes('early'))
    input.onChange(heard)
    await vi.waitFor(() => { expect(heard).toHaveBeenCalledTimes(1) })
    pipe.write(bytes('late'))
    await vi.waitFor(() => { expect(heard).toHaveBeenCalledTimes(2) })
    pipe.end()
    await vi.waitFor(() => { expect(heard).toHaveBeenCalledTimes(3) })
    expect(text(input.take(16))).toBe('earlylate')
  })

  it('leaves what the program has not asked for in the pipe, so its parent waits', async () => {
    const { pipe, input, heard } = piped()
    input.onChange(heard)
    const written = vi.fn()
    pipe.write(new Uint8Array(PIPE_BYTES + 1), written)
    await vi.waitFor(() => { expect(heard).toHaveBeenCalled() })
    expect([input.available, written.mock.calls.length]).toEqual([PIPE_BYTES, 0])
    input.take(1)
    await vi.waitFor(() => { expect(written).toHaveBeenCalled() })
    expect(input.available).toBe(PIPE_BYTES)
  })
})
