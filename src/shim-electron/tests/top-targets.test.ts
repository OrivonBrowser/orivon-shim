// `_top` and `_parent` in a window painted in a frame of the tab stay in the window.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { keepTopTargets } from '../top-targets.js'
import { sameWindow } from './support/same-window.js'

const settle = async (): Promise<void> => { await new Promise<void>((resolve) => { setTimeout(resolve, 10) }) }

function framed (markup: string) {
  const window = new Window({ url: 'http://site.test/', settings: { disableJavaScriptFileLoading: true, handleDisabledFileLoadingAsSuccess: true } })
  window.document.body.innerHTML = markup
  const opened: unknown[][] = []
  Object.defineProperty(window, 'parent', { configurable: true, writable: true, value: {} })
  Object.assign(window, { open: (...args: unknown[]) => { opened.push(args) } })
  keepTopTargets(window)
  return { window: window as unknown as globalThis.Window, document: window.document as unknown as Document, opened }
}

describe('a window in a frame of the tab', () => {
  it('a link and a form that name `_top` or `_parent` go in the window, for as long as the browser reads them', async () => {
    const { window, document } = framed('<a id="a" href="#a" target="_top">a</a><a id="b" href="#b" target="other">b</a><form target="_parent" action="#f"></form>')
    const seen: Array<string | null> = []
    window.addEventListener('click', (event) => { seen.push((event.target as Element).getAttribute('target')); event.preventDefault() })
    window.addEventListener('submit', (event) => { seen.push((event.target as Element).getAttribute('target')); event.preventDefault() })
    document.getElementById('a')!.click()
    document.getElementById('b')!.click()
    document.querySelector('form')!.requestSubmit()
    expect(seen).toEqual(['_self', 'other', '_self'])
    await settle()
    expect([document.getElementById('a')!.getAttribute('target'), document.querySelector('form')!.getAttribute('target')]).toEqual(['_top', '_parent'])
  })

  it('`window.open` of them opens in the window, and every other call is as written', () => {
    const { window, opened } = framed('')
    window.open('/a', '_top')
    window.open('/b', '_blank', 'width=1')
    window.open('/c')
    expect(opened).toEqual([['/a', '_self'], ['/b', '_blank', 'width=1'], ['/c']])
  })

  it('and the next document of the same window is kept so too', () => {
    const markup = '<a href="#a" target="_top">a</a>'
    const made = (): Window => { const each = new Window({ url: 'http://site.test/' }); each.document.body.innerHTML = markup; Object.defineProperty(each, 'parent', { value: {} }); return each }
    const { window, load } = sameWindow<any>(made())
    keepTopTargets(window)
    load(made())
    keepTopTargets(window)
    const link = window.document.querySelector('a')
    link.addEventListener('click', (event: Event) => { event.preventDefault = () => {} })
    link.click()
    expect(link.getAttribute('target')).toBe('_self')
  })

  it('a link is found from inside a shadow tree it holds, and in a drawing', () => {
    const { document } = framed('<a id="a" href="#a" target="_top"><span></span></a><svg><a id="b" xlink:href="#b" target="_top"><text>b</text></a></svg>')
    const root = document.querySelector('span')!.attachShadow({ mode: 'open' })
    root.innerHTML = '<b>x</b>'
    const click = (on: Element): void => { on.dispatchEvent(new (document.defaultView as any).MouseEvent('click', { bubbles: true, composed: true, cancelable: true })) }
    click(root.querySelector('b')!)
    expect(document.getElementById('a')!.getAttribute('target')).toBe('_self')
    click(document.querySelector('text')!)
    expect(document.getElementById('b')!.getAttribute('target')).toBe('_self')
  })

  it('the tab\'s own page is left alone', () => {
    const window = new Window()
    const { open } = window
    keepTopTargets(window)
    expect(window.open).toBe(open)
  })
})
