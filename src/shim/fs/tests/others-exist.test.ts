// Whether anybody else may be changing the site's files, by what a context hears: whoever takes a turn by a name forgets what it remembers of them only then.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Hears = (event: { data: unknown }) => void
let channels: Array<{ onmessage: Hears | null }> = []
beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  channels = []
  vi.stubGlobal('BroadcastChannel', class { onmessage: Hears | null = null; constructor () { channels.push(this) } postMessage (): void {} close (): void {} addEventListener (): void {} })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const links = (from: string): object => ({ t: 'store', from, change: { kind: 'links', gen: 'g', seq: 1, hard: true, at: 0, names: [] } })

it('is not so for what the context that serves this one tells of its links, and is for anybody else', async () => {
  const notices = await import('../notices.js')
  notices.listenStore()
  vi.advanceTimersByTime(1000)
  const hear = (data: object): void => { for (const channel of channels) channel.onmessage?.({ data }) }
  expect(notices.othersExist()).toBe(false)
  hear(links('page'))
  expect(notices.othersExist()).toBe(true)
  notices.servedBy('page')
  expect(notices.othersExist()).toBe(false)
  hear(links('page'))
  expect(notices.othersExist()).toBe(false)
  hear(links('another tab'))
  expect(notices.othersExist()).toBe(true)
  vi.advanceTimersByTime(31_000)
  expect(notices.othersExist()).toBe(false)
  hear({ t: 'fs', path: 'a', kind: 'change' })
  expect(notices.othersExist()).toBe(true)
  vi.advanceTimersByTime(31_000)
  hear({ t: 'watching', from: 'page', count: 1 })
  expect(notices.othersExist()).toBe(true)
})
