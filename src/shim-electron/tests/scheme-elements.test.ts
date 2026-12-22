// The elements of a page that load an address the shim has to fetch: given a `blob:` of the answer, still reading the
// address the page wrote. A happy-dom window stands for the page.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { installSchemeElements, type ElementRealm } from '../scheme-elements.js'

const settle = async (): Promise<void> => { for (let at = 0; at < 5; at++) await new Promise<void>((resolve) => { setTimeout(resolve, 0) }) }

function page (answer: (url: URL) => Response | Promise<Response> = (url) => new Response(`bytes of ${url.href}`, { headers: { 'content-type': 'image/png' } })) {
  const window = new Window({ url: 'http://site.test/', settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true, handleDisabledFileLoadingAsSuccess: true } })
  const asked: string[] = []
  const revoked: string[] = []
  let made = 0
  const realm = {
    document: window.document,
    Element: window.Element,
    MutationObserver: window.MutationObserver,
    Event: window.Event,
    URL: class extends URL {
      static override createObjectURL (): string { return `blob:http://site.test/${String(++made)}` }
      static override revokeObjectURL (url: string): void { revoked.push(url) }
    },
    HTMLImageElement: window.HTMLImageElement,
    HTMLVideoElement: window.HTMLVideoElement,
    HTMLSourceElement: window.HTMLSourceElement,
    HTMLScriptElement: window.HTMLScriptElement,
    HTMLLinkElement: window.HTMLLinkElement
  } as unknown as ElementRealm
  installSchemeElements(realm, {
    wants: (url) => url.protocol === 'app:',
    load: async (url) => { asked.push(url.href); return await answer(url) }
  })
  return { window, document: window.document as unknown as Document, asked, revoked }
}

describe('elements that load a scheme of the app', () => {
  it('a src property: a blob is given, the written address is read back, and another address frees the blob', async () => {
    const { document, asked, revoked } = page()
    const img = document.createElement('img')
    img.src = 'app://x/a.png'
    expect([img.src, img.getAttribute('src')]).toEqual(['app://x/a.png', 'app://x/a.png'])
    await settle()
    expect(asked).toEqual(['app://x/a.png'])
    expect(img.outerHTML).toContain('blob:')
    img.setAttribute('src', '/plain.png')
    expect([img.getAttribute('src'), revoked]).toEqual(['/plain.png', ['blob:http://site.test/1']])
  })

  it('markup the page writes is loaded too, and a srcset keeps its descriptors', async () => {
    const { document, asked } = page()
    document.body.innerHTML = '<img id="a" src="app://x/b.png"><img id="s" srcset="app://x/1.png 1x, /two.png 2x">'
    await settle()
    expect(asked.sort()).toEqual(['app://x/1.png', 'app://x/b.png'])
    expect(document.getElementById('s')!.outerHTML).toMatch(/blob:http:\/\/site\.test\/\d 1x, \/two\.png 2x/)
    expect(document.getElementById('a')!.getAttribute('src')).toBe('app://x/b.png')
  })

  it('an answer that is not ok, or a handler that fails, fires error', async () => {
    const { document } = page((url) => url.pathname === '/gone' ? new Response('', { status: 404 }) : Promise.reject(new TypeError('net::ERR_FAILED')))
    for (const path of ['gone', 'broken']) {
      const img = document.createElement('img')
      let failed = false
      img.addEventListener('error', () => { failed = true })
      img.src = `app://x/${path}`
      await settle()
      expect(failed).toBe(true)
    }
  })

  it('leaves every other address alone', async () => {
    const { document, asked } = page()
    const img = document.createElement('img')
    img.src = 'https://other.test/a.png'
    await settle()
    expect([asked, img.getAttribute('src')]).toEqual([[], 'https://other.test/a.png'])
  })
})
