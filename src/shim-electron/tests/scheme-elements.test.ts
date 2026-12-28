// The elements of a page that load an address the shim has to fetch: given a `blob:` of the answer, still reading the
// address the page wrote. A happy-dom window stands for the page.

import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { markOtherSite } from '../answer-source.js'
import { installSchemeElements, type ElementDeps, type ElementRealm } from '../scheme-elements.js'

/** Puts back what the page before had wrapped: the test DOM's windows share the prototypes a browser gives each page of its own. */
let unwrap = (): void => {}
function wrapsOnce (prototypes: ReadonlyArray<{ readonly prototype: object }>): void {
  const before = prototypes.map(({ prototype }) => [prototype, Object.getOwnPropertyDescriptors(prototype)] as const)
  // orivon:locked-global -- puts a test DOM's prototypes back as they were
  unwrap = () => { for (const [prototype, all] of before) for (const [name, each] of Object.entries(all)) if (each.configurable === true) Object.defineProperty(prototype, name, each) }
}

const settle = async (): Promise<void> => { for (let at = 0; at < 5; at++) await new Promise<void>((resolve) => { setTimeout(resolve, 0) }) }

function page (answer: (url: URL) => Response | Promise<Response> = (url) => new Response(`bytes of ${url.href}`, { headers: { 'content-type': 'image/png' } }), more: Partial<ElementDeps> = {}, markup = '') {
  const window = new Window({ url: 'http://site.test/', settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true, handleDisabledFileLoadingAsSuccess: true } })
  unwrap()
  window.document.body.innerHTML = markup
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
    HTMLLinkElement: window.HTMLLinkElement,
    HTMLIFrameElement: window.HTMLIFrameElement,
    HTMLEmbedElement: window.HTMLEmbedElement,
    Node: window.Node,
    Document: window.Document,
    ShadowRoot: window.ShadowRoot
  } as unknown as ElementRealm
  wrapsOnce(Object.values(realm).filter((each): each is { prototype: object } => typeof each === 'function' && each !== realm.URL))
  installSchemeElements(realm, {
    wants: (url) => url.protocol === 'app:' || url.protocol === 'other:',
    home: () => 'app://x/index.html',
    load: async (url) => { asked.push(url.href); return await answer(url) },
    ...more
  })
  /** An attribute as the browser reads it, not as the page is told it. */
  const written = (element: Element, name: string): string | null => element.attributes.getNamedItem(name)?.value ?? null
  return { window, realm, written, document: window.document as unknown as Document, asked, revoked }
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

  it('a srcset keeps a data: address and an address with commas whole, beside one the shim loads', async () => {
    const { document, asked } = page()
    document.body.innerHTML = '<img id="s" srcset="app://x/1.png 1x, data:image/png;base64,AAAA 2x, https://img.test/w_1,h_2/a.jpg 3x">'
    await settle()
    expect(asked).toEqual(['app://x/1.png'])
    expect(document.getElementById('s')!.outerHTML).toMatch(/blob:http:\/\/site\.test\/\d 1x, data:image\/png;base64,AAAA 2x, https:\/\/img\.test\/w_1,h_2\/a\.jpg 3x/)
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

describe('a frame, whose document would have the page\'s origin', () => {
  const html = (text: string): Response => new Response(text, { headers: { 'content-type': 'text/html' } })
  const wants = (url: URL): boolean => url.protocol === 'app:' || url.host === 'handled.test'
  const other = (url: URL): Response => {
    const answer = html('<p>theirs</p>')
    markOtherSite(answer, `https://other.test${url.pathname}`)
    return answer
  }
  const framed = async (given: ReturnType<typeof page>, address: string, set: (frame: HTMLIFrameElement) => void = () => {}): Promise<HTMLIFrameElement> => {
    const frame = given.document.createElement('iframe')
    set(frame)
    frame.src = address
    given.document.body.append(frame)
    await settle()
    return frame
  }

  it('the app\'s own document of its scheme keeps the origin, and another site\'s bytes there do not', async () => {
    const own = page(() => html('<p>mine</p>'))
    expect(own.written(await framed(own, 'app://x/own.html'), 'sandbox')).toBe(null)
    const theirs = page(other)
    const frame = await framed(theirs, 'app://x/theirs.html')
    expect(theirs.written(frame, 'src')).toBe(`data:text/html;base64,${btoa('<p>theirs</p>')}`)
    expect(theirs.written(frame, 'sandbox')).toMatch(/allow-scripts/)
    expect(theirs.written(frame, 'sandbox')).not.toMatch(/allow-same-origin|allow-popups|allow-top-navigation/)
  })

  it('a frame at another scheme or host is kept apart from the page, as Electron keeps one of another origin, and what is no document is given as it is', async () => {
    const given = page((url) => new Response('<p>y</p>', { headers: { 'content-type': url.pathname.endsWith('.pdf') ? 'application/pdf' : 'text/html' } }))
    const frames = ['app://x/own.html', 'app://id/a.html', 'other://x/a.html', 'other://x/a.pdf'].map((src) => {
      const frame = given.document.createElement('iframe')
      given.document.body.appendChild(frame)
      frame.src = src
      return frame
    })
    await settle()
    expect(frames.map((frame) => given.written(frame, 'src')!.split(':')[0])).toEqual(['blob', 'data', 'data', 'blob'])
    expect(frames.map((frame) => frame.hasAttribute('sandbox'))).toEqual([false, true, true, false])
  })

  it('a frame of the app\'s own document is sandboxed as its answer\'s header says', async () => {
    const given = page(() => new Response('<p>y</p>', { headers: { 'content-type': 'text/html', 'content-security-policy': 'sandbox allow-forms' } }))
    const frame = given.document.createElement('iframe')
    given.document.body.appendChild(frame)
    frame.src = 'app://x/attachment.html'
    await settle()
    expect([given.written(frame, 'src')!.split(':')[0], given.written(frame, 'sandbox')]).toEqual(['data', 'allow-forms'])
  })

  it('a document an https handler makes is kept apart, and another site\'s own answer is left to the browser', async () => {
    const made = page(() => html('<p>made</p>'), { wants })
    expect(made.written(await framed(made, 'https://handled.test/a'), 'sandbox')).toMatch(/allow-scripts/)
    const passed = page(other, { wants })
    const frame = await framed(passed, 'https://handled.test/a')
    expect([passed.written(frame, 'src'), passed.written(frame, 'sandbox')]).toEqual(['https://handled.test/a', null])
  })

  it('a sandbox the page wrote keeps only the words that let the document out of neither its origin nor its frame, whenever it writes it, and has it again with a document of the app\'s', async () => {
    const given = page((url) => url.pathname === '/own.html' ? html('<p>mine</p>') : other(url))
    const frame = await framed(given, 'app://x/theirs.html', (each) => { each.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-top-navigation allow-top-navigation-by-user-activation') })
    expect(given.written(frame, 'sandbox')).toBe('allow-scripts allow-popups')
    frame.setAttribute('sandbox', 'allow-forms allow-same-origin')
    await settle()
    expect(given.written(frame, 'sandbox')).toBe('allow-forms')
    frame.src = 'app://x/own.html'
    await settle()
    expect(given.written(frame, 'sandbox')).toBe('allow-forms allow-same-origin')
  })

  it('no address of the page\'s origin holds another site\'s document, whatever element asked for it', async () => {
    const made: Blob[] = []
    const answers: Record<string, string> = { '/a.svg': 'image/svg+xml', '/page.png': 'text/html', '/none.png': '', '/b.png': 'image/png', '/c.xml': 'application/xhtml+xml' }
    const given = page((url) => { const answer = new Response('<svg/>', { headers: { 'content-type': answers[url.pathname] ?? '' } }); markOtherSite(answer, `https://other.test${url.pathname}`); return answer })
    const { URL: PageURL } = given.realm as unknown as { URL: { createObjectURL: (blob: Blob) => string } }
    const { createObjectURL } = PageURL
    PageURL.createObjectURL = (blob) => { made.push(blob); return createObjectURL(blob) }
    const addresses: Array<string | null> = []
    for (const path of Object.keys(answers)) {
      const img = given.document.createElement('img')
      img.src = `app://x${path}`
      await settle()
      addresses.push(given.written(img, 'src'))
    }
    expect(addresses[0]).toBe(`data:image/svg+xml;base64,${btoa('<svg/>')}`)
    expect(addresses.slice(1).every((address) => address?.startsWith('blob:'))).toBe(true)
    expect(made.map((blob) => blob.type)).toEqual(['application/octet-stream', 'application/octet-stream', 'image/png', 'application/octet-stream'])
  })

  it('a PDF another site answered is shown as it is, and an embedded document of another site\'s fails', async () => {
    const pdf = page(() => { const answer = new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }); markOtherSite(answer, 'https://other.test/a.pdf'); return answer })
    expect(pdf.written(await framed(pdf, 'app://x/a.pdf'), 'sandbox')).toBe(null)
    const { document, written } = page(other)
    const embed = document.createElement('embed')
    let failed = false
    embed.addEventListener('error', () => { failed = true })
    embed.src = 'app://x/theirs.html'
    document.body.append(embed)
    await settle()
    expect([failed, written(embed, 'src')]).toEqual([true, null])
  })

  it('a frame the browser is to load goes there once, unless the app stops it', async () => {
    const goes: string[] = []
    const given = page(() => { throw new Error('not loaded by the shim') }, {
      wants: (url) => url.protocol === 'https:',
      goes: async (url) => {
        goes.push(url.href)
        if (url.pathname === '/blocked') throw new TypeError('net::ERR_BLOCKED_BY_CLIENT')
        return url.pathname === '/moved' ? new URL('https://to.test/here') : url
      }
    })
    expect(given.written(await framed(given, 'https://a.test/plain'), 'src')).toBe('https://a.test/plain')
    expect(given.written(await framed(given, 'https://a.test/blocked'), 'src')).toBe(null)
    const moved = await framed(given, 'https://a.test/moved')
    expect([given.written(moved, 'src'), moved.src]).toEqual(['https://to.test/here', 'https://a.test/moved'])
    expect(goes).toEqual(['https://a.test/plain', 'https://a.test/blocked', 'https://a.test/moved', 'https://to.test/here'])
  })
})

describe('an address a listener hears, which the browser can load too', () => {
  const heard = (stopped: (url: URL) => boolean): { asks: string[], more: Partial<ElementDeps> } => {
    const asks: string[] = []
    return {
      asks,
      more: {
        wants: (url) => url.host === 'other.test',
        asks: async (url) => {
          asks.push(url.pathname)
          if (stopped(url)) throw new TypeError('net::ERR_BLOCKED_BY_CLIENT')
          return url
        }
      }
    }
  }
  const events = (element: Element): string[] => {
    const fired: string[] = []
    for (const type of ['load', 'error']) element.addEventListener(type, () => { fired.push(type) })
    return fired
  }

  it('an image of the page\'s own file is not loaded again: the listener is asked, and one it cancels is taken away', async () => {
    const { asks, more } = heard((url) => url.pathname === '/no.png')
    const given = page(undefined, more, '<img id="yes" src="http://other.test/yes.png"><img id="no" src="http://other.test/no.png">')
    const [yes, no] = ['yes', 'no'].map((id) => given.document.getElementById(id) as HTMLImageElement) as [HTMLImageElement, HTMLImageElement]
    const fired = [events(yes), events(no)]
    await settle()
    expect([asks, given.asked, fired]).toEqual([['/yes.png', '/no.png'], [], [[], ['error']]])
    expect([given.written(yes, 'src'), given.written(no, 'src'), no.src]).toEqual(['http://other.test/yes.png', null, 'http://other.test/no.png'])
  })

  it('a script of the page held for its turn is asked for once, as it is put in the page, and one that ran is left', async () => {
    const { asks, more } = heard(() => true)
    const { document, asked } = page(undefined, more, '<script type="orivon/held" src="http://other.test/held.js"></script><script src="http://other.test/ran.js"></script>')
    const fired = [...document.querySelectorAll('script')].map(events)
    await settle()
    expect([asks, asked, fired]).toEqual([['/ran.js'], [], [[], []]])
    const fresh = document.createElement('script')
    fresh.setAttribute('src', 'http://other.test/held.js')
    document.querySelector('script')?.replaceWith(fresh)
    await settle()
    expect(asked).toEqual(['http://other.test/held.js'])
  })

  it('markup a script writes or copies is taken before the browser asks for it, and loaded once', async () => {
    const { asks, more } = heard(() => true)
    const given = page(undefined, more)
    const { document } = given
    const sources = (): Array<string | null> => [...document.querySelectorAll('img')].map((image) => given.written(image, 'src'))
    document.body.innerHTML = '<img src="http://other.test/1.png"><p></p>'
    document.querySelector('p')!.insertAdjacentHTML('beforeend', '<img src="http://other.test/2.png">')
    const template = document.createElement('div')
    document.querySelector('p')!.outerHTML = '<b><img src="http://other.test/3.png"></b>'
    expect(sources()).toEqual([null, null])
    template.innerHTML = '<img alt="4">'
    const [image] = template.children as unknown as [HTMLImageElement]
    image.attributes.setNamedItem(Object.assign(document.createAttribute('src'), { value: 'http://other.test/4.png' }))
    const copy = template.cloneNode(true) as Element
    expect(given.written(copy.firstElementChild as Element, 'src')).toBe(null)
    await settle()
    expect([given.asked.map((address) => new URL(address).pathname), asks]).toEqual([['/1.png', '/2.png', '/3.png', '/4.png'], []])
  })
})
