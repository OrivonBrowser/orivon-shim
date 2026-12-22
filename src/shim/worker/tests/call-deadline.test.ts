// A synchronous call made under something that ends: the end that carries it out refuses one that reaches it late.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { callDeadline, carriedOutBefore, refuseLate } from '../call-deadline.js'
import { serveOrivon } from '../orivon-server.js'
import { LATE } from '../sync-channel.js'

afterEach(() => { vi.restoreAllMocks() })

describe('a call that must not be carried out late', () => {
  it('carries the earliest time set around it, and none once that is over', () => {
    expect(callDeadline()).toBeUndefined()
    carriedOutBefore(200, () => {
      expect(callDeadline()).toBe(200)
      carriedOutBefore(300, () => { expect(callDeadline()).toBe(200) })
      expect(() => carriedOutBefore(100, () => { expect(callDeadline()).toBe(100); throw new Error('out') })).toThrow('out')
      expect(callDeadline()).toBe(200)
    })
    expect(callDeadline()).toBeUndefined()
  })

  it('is refused after its time, with a code that names it', () => {
    expect(() => { refuseLate(undefined) }).not.toThrow()
    expect(() => { refuseLate(Date.now() + 1000) }).not.toThrow()
    expect(() => { refuseLate(Date.now() - 1) }).toThrow(expect.objectContaining({ code: 'timeout', platformCode: 'ETIMEDOUT' }))
  })

  it('is not made by the page when the message is answered after it', async () => {
    const written: string[] = []
    const { port1, port2 } = new MessageChannel()
    const server = serveOrivon(port1, { fs: { rm: async (path: string) => { written.push(path) } } })
    const reply = async (id: number, by: number): Promise<{ ok: boolean, error?: { code?: string } }> => await new Promise((resolve) => {
      port2.onmessage = ({ data }: MessageEvent<{ id: number, ok: boolean }>) => { if (data.id === id) resolve(data) }
      port2.postMessage({ path: ['fs', 'rm'], args: [String(id)], id, by })
    })
    expect(await reply(1, Date.now() + 60_000)).toMatchObject({ ok: true })
    expect(await reply(2, Date.now() - 1)).toMatchObject({ ok: false, error: { code: LATE } })
    expect(written).toEqual(['1'])
    await server.dispose()
    port1.close()
    port2.close()
  })
})
