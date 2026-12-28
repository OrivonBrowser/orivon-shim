// `webContents.debugger.sendCommand`: the commands of the DevTools protocol a page carries out itself.

import { Window as DomWindow } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import type { DebuggedContents } from '../cdp/types.js'
import type { RealmGlobal } from '../seams.js'
import { createDebugger } from '../web-contents-debugger.js'

function make (fetched: () => Promise<Response> = async () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } })) {
  const view = new DomWindow({ url: 'https://app.example/index.html', settings: { enableIframePageLoading: true } }) as unknown as RealmGlobal & Record<string, any>
  view.eval = (code: string) => (0, eval)(code) as unknown
  view.fetch = fetched
  view.Request = Request
  const jar = [{ name: 'id', value: '7', domain: 'app.example', path: '/', secure: true }]
  const cookies = { get: vi.fn(async () => jar), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) }
  const contents = {
    id: 1,
    getURL: () => 'https://app.example/index.html',
    loadURL: vi.fn(async () => {}),
    reload: vi.fn(),
    focus: vi.fn(),
    setUserAgent: vi.fn(),
    getUserAgent: () => 'Mozilla/5.0 Chrome/140.0.0.0',
    session: { cookies },
    mainFrame: { frameToken: 'f1', url: 'https://app.example/', name: '', origin: 'https://app.example', frames: [] },
    navigationHistory: { getActiveIndex: () => 0, getAllEntries: () => [{ url: 'https://app.example/', title: 'Home' }], goToIndex: vi.fn() }
  } satisfies DebuggedContents
  const debugging = createDebugger({ contents, page: () => view })
  debugging.debugger.attach()
  const send = async (method: string, params?: object): Promise<any> => await debugging.debugger.sendCommand(method, params)
  return { view, contents, cookies, debugging, send }
}

describe('the commands a page carries out', () => {
  it('runs code and answers it by value, and reports what it throws', async () => {
    const { send } = make()
    await expect(send('Runtime.evaluate', { expression: '1 + 1' })).resolves.toEqual({ result: { type: 'number', value: 2, description: '2' } })
    await expect(send('Runtime.evaluate', { expression: 'Promise.resolve({ a: [1] })', awaitPromise: true, returnByValue: true }))
      .resolves.toMatchObject({ result: { type: 'object', value: { a: [1] } } })
    await expect(send('Runtime.callFunctionOn', { functionDeclaration: 'function (a, b) { return a + b }', arguments: [{ value: 'x' }, { value: 'y' }] }))
      .resolves.toEqual({ result: { type: 'string', value: 'xy' } })
    await expect(send('Runtime.evaluate', { expression: 'null.x' })).resolves.toMatchObject({ exceptionDetails: { text: 'Uncaught' } })
    await expect(send('Runtime.enable')).resolves.toEqual({})
  })

  it('drives the page and answers its frames and history', async () => {
    const { send, contents } = make()
    await expect(send('Page.navigate', { url: 'https://app.example/next' })).resolves.toEqual({ frameId: 'f1' })
    expect(contents.loadURL).toHaveBeenCalledWith('https://app.example/next')
    await expect(send('Page.getFrameTree')).resolves.toMatchObject({ frameTree: { frame: { id: 'f1', url: 'https://app.example/' } } })
    await expect(send('Page.getNavigationHistory')).resolves.toMatchObject({ currentIndex: 0, entries: [{ id: 0, title: 'Home' }] })
    await expect(send('Browser.getVersion')).resolves.toMatchObject({ product: 'Chrome/140.0.0.0' })
  })

  it('runs a script given for new documents before the next page runs', async () => {
    const { send, debugging, view } = make()
    const ran = vi.fn()
    view.eval = ran
    const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.x = 1' })
    debugging.newDocument()
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
    debugging.newDocument()
    expect(ran.mock.calls).toEqual([['window.x = 1']])
  })

  it('reports the page\'s fetches and keeps their bodies', async () => {
    const { send, debugging, view } = make()
    const heard: Array<[string, any]> = []
    debugging.debugger.on('message', (_event: unknown, method: string, params: any) => { heard.push([method, params]) })
    const own = view.fetch
    await send('Network.enable')
    await view.fetch('https://app.example/data')
    await new Promise<void>((resolve) => { setTimeout(resolve, 10) })
    expect(heard.map(([method]) => method)).toEqual(['Network.requestWillBeSent', 'Network.responseReceived', 'Network.loadingFinished'])
    expect(heard[1]?.[1].response).toMatchObject({ status: 200, mimeType: 'application/json' })
    await expect(send('Network.getResponseBody', { requestId: heard[0]?.[1].requestId })).resolves.toEqual({ body: '{"a":1}', base64Encoded: false })
    debugging.debugger.detach()
    expect(view.fetch).toBe(own)
  })

  it('goes on reporting on the page that loads after the domain was enabled', async () => {
    const { contents, view } = make()
    let page: typeof view | undefined
    const debugging = createDebugger({ contents, page: () => page })
    debugging.debugger.attach()
    const heard: string[] = []
    debugging.debugger.on('message', (_event: unknown, method: string) => { heard.push(method) })
    await debugging.debugger.sendCommand('Network.enable')
    const fetchOnce = async (of: typeof view): Promise<void> => {
      page = of
      debugging.newDocument()
      await of.fetch('https://app.example/data')
      await new Promise<void>((resolve) => { setTimeout(resolve, 10) })
    }
    await fetchOnce(view)
    await fetchOnce(make().view)
    expect(heard.filter((method) => method === 'Network.requestWillBeSent')).toHaveLength(2)
    await debugging.debugger.sendCommand('Network.disable')
    const next = make().view
    await fetchOnce(next)
    expect(heard.filter((method) => method === 'Network.requestWillBeSent')).toHaveLength(2)
  })

  it('reads and writes the session\'s cookies', async () => {
    const { send, cookies } = make()
    await expect(send('Network.getAllCookies')).resolves.toMatchObject({ cookies: [{ name: 'id', value: '7', secure: true, session: true }] })
    await send('Network.setCookie', { name: 'a', value: 'b', domain: 'app.example', secure: true })
    expect(cookies.set).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://app.example/', name: 'a' }))
    await send('Network.clearBrowserCookies')
    expect(cookies.remove).toHaveBeenCalledWith('https://app.example/', 'id')
  })

  it('sends input the page hears as a script\'s', async () => {
    const { send, view } = make()
    const document = view.document as unknown as Document
    const heard: string[] = []
    for (const type of ['keydown', 'mousedown', 'click']) document.addEventListener(type, () => { heard.push(type) })
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', modifiers: 2 })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1, y: 1, button: 'left', clickCount: 1 })
    expect(heard).toEqual(['keydown', 'mousedown', 'click'])
  })
})
