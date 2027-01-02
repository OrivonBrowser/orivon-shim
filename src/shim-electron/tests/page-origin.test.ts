// The origin the app's servers are told for a page of the app: what its first window was loaded with, over the real parts.

import { describe, expect, it } from 'vitest'
import { desktopOrigin, PAGE_ORIGIN } from '../page-origin.js'
import { nextTask, realPage } from './support/real-page.js'

describe('the origin of a window on a desktop', () => {
  it('is file:// for a file, and the scheme and host for any other address that has them', () => {
    expect(desktopOrigin('file:///opt/app/index.html#/home')).toBe('file://')
    expect(desktopOrigin('app://bundle/index.html')).toBe('app://bundle')
    expect(desktopOrigin('http://localhost:3000/a?b')).toBe('http://localhost:3000')
    for (const none of [undefined, '', 'about:blank', 'data:text/html,x', 'index.html']) expect(desktopOrigin(none)).toBeUndefined()
  })

  it('is answered for the first window, as it is when a server asks', async () => {
    const { global, electron } = realPage({})
    const { app, BrowserWindow } = electron as any
    const origin = (): string | undefined => (global as unknown as Record<symbol, () => string | undefined>)[PAGE_ORIGIN]?.()
    await app.whenReady()
    expect(origin()).toBeUndefined()
    const window = new BrowserWindow()
    expect(origin()).toBeUndefined()
    void window.loadFile('index.html').catch(() => {})
    await nextTask()
    expect(origin()).toBe('file://')
  })
})
