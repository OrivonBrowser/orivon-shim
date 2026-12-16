// An `AbortSignal` between two realms that each have a class of their own (two test windows, as a browser's tab and
// its frame are): it crosses as a signal of the receiver that aborts when the original does, because a browser checks
// the signal a call takes by that class, and a stand-in of the original is no instance of it.

import { Window } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import { crossingOf } from '../realm-crossing.js'
import type { RealmGlobal } from '../seams.js'

type Page = Window & typeof globalThis

function realms (): { tab: Page, frame: Page, here: (value: unknown) => unknown, there: (value: unknown) => unknown, standIn: (value: unknown) => unknown } {
  const [tab, frame] = [new Window({ url: 'http://site.test/' }) as unknown as Page, new Window({ url: 'http://site.test/' }) as unknown as Page]
  const { here, there, standIn } = crossingOf(frame as unknown as RealmGlobal, tab as unknown as RealmGlobal)
  return { tab, frame, here, there, standIn }
}

describe('an AbortSignal', () => {
  it("crosses as a signal of the receiver that aborts when the original does, with the original's reason crossed", () => {
    const { tab, frame, there } = realms()
    const controller = new frame.AbortController()
    const crossed = there(controller.signal) as AbortSignal
    expect(crossed).toBeInstanceOf(tab.AbortSignal)
    expect(crossed).not.toBeInstanceOf(frame.AbortSignal)
    expect(crossed.aborted).toBe(false)
    const reason = new frame.Error('stop')
    controller.abort(reason)
    expect(crossed.aborted).toBe(true)
    expect(crossed.reason).not.toBe(reason)
    expect(crossed.reason).toBeInstanceOf(tab.Error)
    expect((crossed.reason as Error).message).toBe('stop')
  })

  it('is aborted at once, with its reason, when the original already is', () => {
    const { tab, frame, there } = realms()
    const early = new frame.AbortController()
    early.abort(new frame.Error('early'))
    const crossed = there(early.signal) as AbortSignal
    expect(crossed).toBeInstanceOf(tab.AbortSignal)
    expect([crossed.aborted, (crossed.reason as Error).message, crossed.reason instanceof tab.Error]).toEqual([true, 'early', true])
    const plain = new frame.AbortController()
    plain.abort()
    const defaulted = there(plain.signal) as AbortSignal
    expect(defaulted).toBeInstanceOf(tab.AbortSignal)
    expect([defaulted.aborted, (defaulted.reason as Error).name, defaulted.reason instanceof tab.Error]).toEqual([true, 'AbortError', true])
  })

  it('is one signal of the receiver for one original, which crosses back as the original', () => {
    const { tab, frame, here, there } = realms()
    const original = new frame.AbortController().signal
    expect(there(original)).toBeInstanceOf(tab.AbortSignal)
    expect(there(original)).toBe(there(original))
    expect(here(there(original))).toBe(original)
  })

  it('is listened to once, whatever the number of calls it crosses with, by a listener that removes itself as it runs', () => {
    const { frame, there } = realms()
    const controller = new frame.AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const crossed = [1, 2, 3].map(() => (there({ signal: controller.signal }) as { signal: AbortSignal }).signal)
    expect(new Set(crossed).size).toBe(1)
    expect(add.mock.calls.map(([type, , options]) => [type, options])).toEqual([['abort', { once: true }]])
    controller.abort()
    expect(crossed.map((signal) => signal.aborted)).toEqual([true, true, true])
  })

  it('is the receiver\'s in what a call takes: the options of a dial are the receiver\'s own data around it', () => {
    const { tab, frame, there } = realms()
    const controller = new frame.AbortController()
    const options = there({ host: '127.0.0.1', port: 9, signal: controller.signal }) as { host: string, port: number, signal: AbortSignal }
    expect([options instanceof tab.Object, options.host, options.port, options.signal instanceof tab.AbortSignal]).toEqual([true, '127.0.0.1', 9, true])
    controller.abort()
    expect(options.signal.aborted).toBe(true)
  })

  it('is what a stand-in of its controller answers, and the controller aborts both', () => {
    const { tab, frame, there } = realms()
    const controller = new frame.AbortController()
    const standIn = there(controller) as AbortController
    expect(standIn.signal).toBeInstanceOf(tab.AbortSignal)
    expect(standIn.signal).toBe(there(controller.signal))
    standIn.abort(new tab.Error('from the tab'))
    expect(controller.signal.aborted).toBe(true)
    expect(standIn.signal.aborted).toBe(true)
  })

  it('is the frame\'s own when it crosses the other way', () => {
    const { tab, frame, here } = realms()
    const controller = new tab.AbortController()
    const crossed = here(controller.signal) as AbortSignal
    expect(crossed).toBeInstanceOf(frame.AbortSignal)
    controller.abort(new tab.Error('from the tab'))
    expect([crossed.aborted, crossed.reason instanceof frame.Error, (crossed.reason as Error).message]).toEqual([true, true, 'from the tab'])
  })
})
