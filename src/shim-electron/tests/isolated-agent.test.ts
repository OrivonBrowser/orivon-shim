// What works in a page that has an origin of its own (`isolated-agent.ts`): its `on...` attributes, its `location`, its
// forms, and where its links take a window or a view. The document here is the test DOM's, which runs no attribute, as a
// browser under the site's policy does not.

import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { renameLocation } from '../isolated-location.js'
import { RUNTIME_GLOBAL } from '../seams.js'
import { until, type HeldPage } from './support/held-page.js'
import { electronOf, openTab, type Site } from './support/hidden-page.js'
import { CONFIG, openIsolatedFrames, type IsolatedFrames } from './support/isolated-frame.js'

const opened: HeldPage[] = []
afterEach(async () => { for (const each of opened.splice(0)) await each.close() })

type Contents = InstanceType<ReturnType<typeof electronOf>['BrowserWindow']>['webContents']
interface Shown {
  readonly log: string[]
  readonly frames: IsolatedFrames
  readonly contents: Contents
  /** The document shown last. */
  readonly page: () => HeldPage
}

/** An app whose window, or a view of it, shows `body` as a `data:` page; every `http` address is one its handler makes. */
async function show (body: string, where: 'window' | 'view' = 'window', options: object = {}, webPreferences: object = {}): Promise<Shown> {
  const code = `(() => {
    const { app, BrowserWindow, WebContentsView, protocol } = ${RUNTIME_GLOBAL}.runtime.require('electron')
    app.whenReady().then(async () => {
      protocol.handle('http', async (request) => answerOf(request.method + ' ' + request.url + ' ' + await request.text()))
      const win = new BrowserWindow(where === 'view' ? {} : { webPreferences })
      const held = where === 'view' ? new WebContentsView({ webPreferences }) : win
      if (where === 'view') win.contentView.addChildView(held)
      const contents = window.contents = held.webContents
      for (const name of ['did-start-loading', 'did-navigate', 'did-navigate-in-page', 'will-navigate', 'dom-ready']) contents.on(name, (event, url) => log(typeof url === 'string' ? name + ' ' + url.slice(0, 60) : name))
      contents.on('did-fail-load', (event, code, what, url) => log('did-fail-load ' + url.slice(0, 60)))
      await contents.loadURL(first, options)
      log('ready')
    })
  })()`
  const site: Site = { config: CONFIG, files: { 'orivon-electron/main.js': code }, log: [], pages: opened }
  let frames: IsolatedFrames | undefined
  const tab = await openTab(site, '<!doctype html><html><head></head><body></body></html>', (held) => {
    Object.assign(held.view, {
      where,
      options,
      webPreferences,
      first: `data:text/html,${encodeURIComponent(body)}`,
      answerOf: (text: string) => { site.log.push(`handler ${text}`); if (text.includes('/moved.js ')) return new Response(null, { status: 302, headers: { location: 'http://else.test/a.js' } }); if (text.includes('.js ')) return new Response('window.ran = (window.ran || []).concat(location.pathname || 1)', { headers: { 'content-type': 'text/javascript' } }); return new Response(`<title>${text.slice(0, 20)}</title>`, { headers: { 'content-type': 'text/html' } }) }
    })
    frames = openIsolatedFrames(held, opened)
  })
  await until('main', () => site.log.includes('ready'))
  const made = frames as IsolatedFrames
  return { log: site.log, frames: made, contents: (tab.view as unknown as { contents: Contents }).contents, page: () => made.opened.at(-1) as HeldPage }
}
const later = async (): Promise<void> => { await new Promise<void>((resolve) => { setTimeout(resolve, 40) }) }

describe('a script of an isolated page with an `integrity`', () => {
  it('runs only where the bytes the address answered meet it', async () => {
    const good = createHash('sha384').update('window.ran = (window.ran || []).concat(location.pathname || 1)').digest('base64')
    const { contents } = await show(`<script>document.addEventListener("error", () => { window.refused = true }, true)</script><script src="http://made.test/a.js" integrity="sha384-${good}"></script><script src="http://made.test/b.js" integrity="sha384-${'A'.repeat(64)}"></script>`)
    expect(await contents.executeJavaScript('[window.ran.length, window.refused === true]')).toEqual([1, true])
  })
})

describe('the policy of an isolated page', () => {
  it('lets run what a browser would: the script its nonce names, and neither another inline one nor an attribute', async () => {
    const { contents } = await show(`<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-n1' 'unsafe-eval' http://made.test"><script nonce="n1">window.ran = ['named']</script><script>window.ran.push('injected')</script><button onclick="window.ran.push('attribute')">x</button>`)
    expect(await contents.executeJavaScript('document.querySelector("button").click(), window.ran')).toEqual(['named'])
  })
})

describe('a script address that redirects', () => {
  it('runs only where the policy takes the address it led to', async () => {
    const { contents } = await show(`<meta http-equiv="Content-Security-Policy" content="script-src http://made.test 'unsafe-eval'"><script src="http://made.test/moved.js"></script><script src="http://made.test/own.js"></script>`)
    expect(await contents.executeJavaScript('window.ran.length')).toBe(1)
  })
})

describe('an `on...` attribute of an isolated page', () => {
  it('runs as the browser runs it: event, the names of its element and of what its scripts define', async () => {
    const { contents, page, frames } = await show('<form name="f"><button name="b" value="7" onclick="heard = [event.type, value, title2()]">x</button></form><script>window.title2 = () => "defined"</script>')
    const button = page().document.querySelector('button') as HTMLButtonElement
    const click = new (page().view.Event)('click', { bubbles: true, cancelable: true })
    button.dispatchEvent(click)
    expect(await contents.executeJavaScript('window.heard')).toEqual(['click', '7', 'defined'])
    expect(button.getAttribute('onclick')).toContain('heard')
    expect(frames.errors).toEqual([])
  })

  it('one written, changed or taken away later is followed, and one of a page whose own policy refuses it does not run', async () => {
    const { contents, page } = await show('<p></p>')
    await contents.executeJavaScript('window.count = 0; document.body.innerHTML = \'<button onclick="count += 1">x</button>\'; document.querySelector("button").click(); count')
    const { document } = page()
    const button = document.querySelector('button') as HTMLButtonElement
    button.click()
    button.setAttribute('onclick', 'count += 10')
    button.click()
    button.removeAttribute('onclick')
    await later()
    button.click()
    expect(await contents.executeJavaScript('window.count')).toBe(12)

    const strict = await show('<meta http-equiv="Content-Security-Policy" content="script-src \'none\'"><button onclick="window.count = 1">x</button>')
    strict.page().document.querySelector('button')?.click()
    expect(await strict.contents.executeJavaScript('window.count')).toBeUndefined()
  })
})

describe('the location of an isolated page', () => {
  it.each(['location.href = "http://made.test/next"', 'location = "http://made.test/next"', 'window.location.assign("http://made.test/next")', 'document.location.replace("http://made.test/next")'])('%s: webContents hears it, and shows the page there', async (line) => {
    const { log, contents } = await show(`<script>setTimeout(() => { ${line} }, 5)</script>`)
    await until('the next page', () => log.includes('did-navigate http://made.test/next'))
    expect(log.filter((each) => /^(will-navigate|handler)/.test(each))).toEqual(['will-navigate http://made.test/next', 'handler GET http://made.test/next '])
    expect(contents.getURL()).toBe('http://made.test/next')
  })

  it('reads as the address the app knows, and a reload loads the page again', async () => {
    const { log, contents } = await show('<title>here</title>')
    expect(await contents.executeJavaScript('[location.href, location.protocol, String(window.location), `${location.origin}`]')).toEqual([contents.getURL(), 'data:', contents.getURL(), 'null'])
    await expect(contents.executeJavaScript('location.href = "relative.html"')).rejects.toThrow('not a valid URL')
    const starts = (): number => log.filter((each) => each === 'did-start-loading').length
    const before = starts()
    await contents.executeJavaScript('setTimeout(() => location.reload(), 0); 1')
    await until('the load', () => starts() === before + 1)
  })

  it.each([
    ['a.location = 1; b = { location: 2 }; location: for (;;) break location', undefined],
    ['function f (location) { return location }', undefined],
    ['const { location } = x; location.href', undefined],
    ['"location"; /location/; // location', undefined],
    ['x = { location }', 'x = { location: __orivonLocation }'],
    ['self["location"].href; top.document.location', '__orivonLocation.href; __orivonLocation'],
    ['const { location } = x; window.location.href', 'const { location } = x; __orivonLocation.href'],
    ['this is no script location', undefined]
  ])('renameLocation: %s', (source, expected) => {
    expect(renameLocation(source)).toBe(expected ?? source)
  })
})

describe('a form of an isolated page', () => {
  const FORM = '<form method="post" action="http://made.test/post"><input name="one" value="1 &amp; 2"><button name="b" value="x">go</button><button id="get" formmethod="get" formaction="http://made.test/get">get</button></form>'
  const press = ({ page }: Shown, selector: string): void => {
    const { document, view } = page()
    const button = document.querySelector(selector)
    const form = document.querySelector('form') as HTMLFormElement
    form.dispatchEvent(Object.assign(new view.Event('submit', { bubbles: true, cancelable: true }), { submitter: button }))
  }

  it('that posts is heard by the app\'s handler with its fields, and one that gets as its button says goes by its address', async () => {
    const one = await show(FORM)
    press(one, 'button')
    await until('the post', () => one.log.some((line) => line.startsWith('handler POST')))
    expect(one.log.filter((line) => /^(will-navigate|handler)/.test(line))).toEqual(['will-navigate http://made.test/post', 'handler POST http://made.test/post one=1+%26+2&b=x'])
    const two = await show(FORM)
    press(two, '#get')
    await until('the get', () => two.log.some((line) => line.startsWith('handler GET')))
    expect(two.log.filter((line) => line.startsWith('handler')).join()).toMatch(/http:\/\/made\.test\/get\?one=1\+%26\+2/)
  })

  it('submit() called by a script goes the same way, with no button', async () => {
    const { log, contents } = await show(FORM)
    await contents.executeJavaScript('setTimeout(() => document.querySelector("form").submit(), 0); 1')
    await until('the post', () => log.includes('handler POST http://made.test/post one=1+%26+2'))
  })
})

describe('an isolated page of a view', () => {
  it('leaves a vbscript: link to the browser, as it does data:', async () => {
    const { log, page } = await show('<a href="vbscript:x">v</a><a href="data:,x">d</a>', 'view')
    for (const link of Array.from(page().document.querySelectorAll('a'))) link.click()
    await later()
    expect(log.filter((line) => /^will-navigate (vbscript|data):,?x/.test(line))).toEqual([])
  })

  it('a link says will-navigate, and leads where the view may go: a page it cannot show fails the load and leaves main able to load another', async () => {
    const { log, contents, page } = await show('<a href="http://made.test/next">x</a>', 'view')
    let stopped = 0
    const stop = (event: { preventDefault: () => void }): void => { stopped++; event.preventDefault() }
    contents.on('will-navigate', stop)
    page().document.querySelector('a')?.click()
    await until('the question', () => stopped > 0)
    await later()
    expect([stopped, log.at(-1)]).toEqual([1, 'will-navigate http://made.test/next'])
    contents.removeListener('will-navigate', stop)
    page().document.querySelector('a')?.click()
    await until('the load', () => log.includes('did-fail-load http://made.test/next'))
    await expect(contents.executeJavaScript('1')).rejects.toThrow()
    await contents.loadURL('data:text/html,<title>again</title>')
    expect(contents.getTitle()).toBe('again')
  })
})

describe('a window made with `javascript: false`', () => {
  it('runs none of a page\'s scripts or attributes, and still what main asks', async () => {
    const { contents } = await show('<script>window.ran = 1</script><button onclick="window.ran = 2">x</button>', 'view', {}, { javascript: false })
    expect(await contents.executeJavaScript('document.querySelector("button").click(), typeof window.ran')).toBe('undefined')
  })
})
