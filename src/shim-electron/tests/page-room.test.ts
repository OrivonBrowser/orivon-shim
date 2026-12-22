// The strip a menu bar takes: the root made the box under it, or pushed down where the page scrolls, and `vh` lengths
// written to leave it out.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { createPageRoom, withoutStrip, type RoomPage } from '../page-room.js'

describe('the page room', () => {
  it('writes each vh length less its share of the strip, and leaves every other value as written', () => {
    const less = (length: string, share: number): string => `calc(${length} - var(--orivon-menubar-height, 0px) * ${String(share)})`
    expect(withoutStrip('100vh')).toBe(less('100vh', 1))
    expect(withoutStrip('calc(50dvh - 4px)')).toBe(`calc(${less('50dvh', 0.5)} - 4px)`)
    expect(withoutStrip(withoutStrip('100vh'))).toBe(less('100vh', 1))
    for (const value of ['100vw', '#0vh1', 'url(a-10vh.png)', 'var(--x-10vh)', '12px']) expect(withoutStrip(value)).toBe(value)
  })

  it('rewrites sheets and inline styles while it takes room, and gives it back', () => {
    const window = new Window({ url: 'http://site.test/' })
    const document = window.document as unknown as Document
    document.head.innerHTML = '<style>.a { height: 100vh }</style>'
    document.body.innerHTML = '<div style="min-height: 50vh"></div>'
    const room = createPageRoom(window as unknown as RoomPage)
    room.take(28)
    const taken = (): string => (document.adoptedStyleSheets.at(-1) as CSSStyleSheet).cssRules[0]?.cssText ?? ''
    expect(taken()).toContain('--orivon-menubar-height: 28px')
    expect((document.styleSheets[0]?.cssRules[0] as CSSStyleRule).style.height).toContain('var(--orivon-menubar-height, 0px)')
    expect((document.body.firstElementChild as HTMLElement).style.minHeight).toContain('var(--orivon-menubar-height, 0px)')
    room.take(0)
    expect((document.adoptedStyleSheets.at(-1) as CSSStyleSheet).cssRules.length).toBe(0)
  })
})
