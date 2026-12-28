// `screen`: one display, the one the tab is on, read off the page's own `screen`.

import { describe, expect, it } from 'vitest'
import { createScreen } from '../screen.js'

function page () {
  const listeners: Array<(event: { screenX: number, screenY: number }) => void> = []
  const resized: Array<() => void> = []
  return {
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 40, colorDepth: 30, orientation: { angle: 90 } },
    devicePixelRatio: 2,
    addEventListener: (type: string, listener: (event: { screenX: number, screenY: number }) => void) => {
      if (type === 'resize') resized.push(listener as unknown as () => void)
      else listeners.push(listener)
    },
    resize: () => { for (const listener of resized) listener() },
    move: (screenX: number, screenY: number) => { for (const listener of listeners) listener({ screenX, screenY }) }
  }
}

describe('screen', () => {
  it('answers one display, read from the page\'s screen at each call', () => {
    const realm = page()
    const screen = createScreen(realm)
    const display = screen.getPrimaryDisplay()
    expect(display).toMatchObject({
      id: 1,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      size: { width: 1920, height: 1080 },
      workArea: { x: 0, y: 40, width: 1920, height: 1040 },
      workAreaSize: { width: 1920, height: 1040 },
      scaleFactor: 2,
      rotation: 90,
      colorDepth: 30,
      internal: false
    })
    expect(screen.getAllDisplays()).toEqual([display])
    expect([screen.getDisplayMatching({ x: 5000, y: 0, width: 10, height: 10 }), screen.getDisplayNearestPoint({ x: -40, y: 9 })]).toEqual([display, display])
    realm.screen.width = 1280
    expect(screen.getPrimaryDisplay().bounds.width).toBe(1280)
  })

  it('getCursorScreenPoint answers where the pointer last was over the page, and the origin before it moved there', () => {
    const realm = page()
    const screen = createScreen(realm)
    expect(screen.getCursorScreenPoint()).toEqual({ x: 0, y: 0 })
    realm.move(640.4, 480.6)
    expect(screen.getCursorScreenPoint()).toEqual({ x: 640, y: 481 })
  })

  it('in a realm with no screen the display is empty, not missing', () => {
    const screen = createScreen({})
    expect(screen.getPrimaryDisplay()).toMatchObject({ bounds: { x: 0, y: 0, width: 0, height: 0 }, scaleFactor: 1, rotation: 0 })
  })

  it('tells display-metrics-changed to a listener added after removeAllListeners', () => {
    const realm = page()
    const screen = createScreen(realm)
    screen.removeAllListeners()
    const seen: unknown[] = []
    screen.on('display-metrics-changed', (_event: unknown, _display: unknown, changed: unknown) => { seen.push(changed) })
    realm.screen.width = 1280
    realm.resize()
    expect(seen.length).toBeGreaterThan(0)
  })

  it('is an emitter that keeps a listener, and any other member throws by name', () => {
    const screen = createScreen({})
    expect(screen.on('display-added', () => {}).listenerCount('display-added')).toBe(1)
    expect(() => (screen as unknown as Record<string, () => unknown>).captureDisplay!()).toThrow(/screen\.captureDisplay/)
  })
})
