// A document that is not the app's own (`answer-source.ts`), in a frame of the tab with an origin of its own: one of a
// `data:` address, or one a handler of `http` or `https` makes itself. The frame is sandboxed without
// `allow-same-origin`, so the browser keeps the app, its `orivon`, the site's storage and the preload's bridge out of
// its reach, and it out of the tab's. What a `webContents` does with such a page goes through the agent that is the
// document's first script (`isolated-agent.ts`): `executeJavaScript`, `insertCSS`, its title, its printing, the windows
// and the addresses it asks for, and its requests, which the tab sends as a page of `origin` sends them. The page of a
// window that gives its page Node has `ipcRenderer` too, over the agent's port (`isolated-ipc.ts`), and nothing more of it.
//
// The document is the frame's `srcdoc`, its scripts held, and inherits the site's policy. It has no address of its own: a
// `blob:` the tab made would be one of the app's origin, and whatever opened it outside the frame would have that origin.
//
// The page may write on its port by hand, so nothing it says is taken for what its agent would have said: each command is
// checked here, and none of them names a target, a window or an address the page could not reach in a browser.

import { MIRRORS, textContents } from './clipboard-mirror.js'
import { keepMessagesApart } from './apart-messages.js'
import { refuse } from './errors.js'
import { holdScripts } from './held-script.js'
import { meetsIntegrity } from './integrity.js'
import { checkInput, PAGE_INPUT, type InputEvent } from './input-events.js'
import { PAGE_STYLE } from './insert-css.js'
import { HELLO, ISOLATED_ATTRIBUTE, type AgentOptions, type AskedForm, type AskedAnswer, type AskedRequest, type AskedScript, type FromFrame, type FromRenderer, type FromTab, type NodeSeed } from './isolated-channel.js'
import { opaqueAnswer } from './client-fetch.js'
import { APP_ADDRESS } from './window-load.js'
import { allowsOrigin, mayCross, exposed, taints } from './cors-preflight.js'
import { PICTURE_SOURCE, type PictureSource } from './picture-source.js'
import { pagePolicy, policiesOf, runsHeld } from './page-policy.js'
import { readRule } from './print-paper.js'
import { asPageRequest, type Onward, type SchemeTable } from './protocol.js'
import { postedForm, type PostedForm } from './served-page.js'
import type { IpcSide, RealmGlobal } from './seams.js'
import type { ShownPage } from './shown-page.js'
import { OWN_TARGETS, openOutside } from './window-open.js'

/** What the frame may do. Never `allow-same-origin`, and no popups: a window it asks for is put to the app. */
export const ISOLATED_SANDBOX = 'allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads allow-presentation allow-orientation-lock'

export interface IsolatedDocument {
  readonly html: string
  /** The address the app knows the page by. */
  readonly address: string
  /** What its relative addresses are read against, where that is not its own address. */
  readonly base?: string | undefined
  /** The origin its requests are sent as: `null` for an origin of its own. */
  readonly origin: string
  /** The `Content-Security-Policy` header of the answer it is made of. */
  readonly policy?: string | null | undefined
  /** `false`: none of its scripts runs. */
  readonly scripts?: boolean | undefined
}

export interface IsolatedFrame {
  readonly tab: RealmGlobal
  /** The runtime script of the build, whose first module is the agent; `undefined` in a page no build placed one for. */
  readonly runtime: string | undefined
  /** Marks and places the element before it is added. */
  readonly lay: (element: HTMLElement) => void
  /** Gives `page.fetch` the way to other sites that a page of `origin` has (`other-origins.ts`), to no address `allows` refuses. */
  readonly network?: ((page: RealmGlobal, origin: string, allows: (url: URL, redirected: boolean) => boolean) => void) | undefined
  /** Whether the session the page is in has a proxy. */
  readonly proxied?: (() => boolean) | undefined
  readonly schemes?: (() => SchemeTable | undefined) | undefined
  /** The window's end of the message bus, for a page that has `ipcRenderer`; without it the page has no `require` and its messages are not heard. */
  readonly ipc?: IpcSide | undefined
  /** The page's window goes to `address`, with what a form of the page posts there. */
  readonly go?: ((address: string, posted?: PostedForm) => void) | undefined
  /** The page asks to be loaded again. */
  readonly reload?: (() => void) | undefined
  readonly report: (error: unknown) => void
}

interface Latch { readonly promise: Promise<void>, readonly open: () => void }

function latch (): Latch {
  let open = (): void => {}
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/** Thrown by the page's `fetch` where the tab has nothing to send its request with. */
const NATIVE = new Error('the frame sends this request itself')

/** Where a page of another site never takes its window, whatever serves the scheme. */
const NEVER = new Set(['about:', 'blob:', 'data:', 'file:', 'filesystem:', 'javascript:'])

/** What nothing relative can be read against, as nothing can against a `data:` address. */
const NO_BASE = 'about:blank'

/** A text of the page's. Another value is no agent's, and turning it into one could throw, as an error of the app's. */
const textOf = (value: unknown): string => typeof value === 'string' ? value : ''

/** What a form of the page posts, as the request that carries it. */
function postedOf ({ fields, kind }: AskedForm): PostedForm {
  const form = new FormData()
  for (const field of Array.isArray(fields) ? fields as unknown[] : []) {
    const [name, value] = Array.isArray(field) ? field as unknown[] : []
    if (value instanceof Blob) form.append(textOf(name), value)
    else if (typeof value === 'string') form.append(textOf(name), value)
  }
  return postedForm(form, textOf(kind))
}

/** The document's text: its scripts held, its base, and the agent first. A `srcdoc` with no base of its own would read a relative address against the tab's. */
function compose (tab: RealmGlobal, given: IsolatedDocument, runtime: string | undefined, options: Omit<AgentOptions, 'policies' | 'scripts'>): { readonly text: string, readonly policies: readonly string[], readonly written: ReadonlySet<string> } {
  const parsed = new (tab as unknown as { DOMParser: typeof DOMParser }).DOMParser().parseFromString(given.html, 'text/html')
  const policies = policiesOf(parsed, given.policy ?? null)
  const scripts = given.scripts !== false
  // Held where the agent can run them, and where none of them may run at all.
  if (runtime !== undefined && (!scripts || runsHeld(policiesOf(parsed, null)))) holdScripts(parsed)
  const own = parsed.querySelector('base[href]')
  let address = given.base ?? NO_BASE
  try { address = new URL(own?.getAttribute('href') ?? '', given.base).href } catch {}
  const base = own ?? parsed.createElement('base')
  base.setAttribute('href', address)
  if (own === null) parsed.head.prepend(base)
  /** The addresses of the scripts the document was written with. */
  const written = new Set<string>()
  for (const script of Array.from(parsed.querySelectorAll('script[src]'))) { try { written.add(new URL(script.getAttribute('src') ?? '', address).href) } catch {} }
  if (runtime !== undefined) {
    const agent = parsed.createElement('script')
    agent.setAttribute('src', runtime)
    agent.setAttribute(ISOLATED_ATTRIBUTE, JSON.stringify({ ...options, policies, scripts } satisfies AgentOptions))
    parsed.head.prepend(agent)
  }
  return { text: (parsed.doctype === null ? '' : '<!doctype html>') + parsed.documentElement.outerHTML, policies, written }
}

/** What the tab's `process` hands a page given Node, in the tab's own strings. */
function nodeSeed (tab: RealmGlobal): NodeSeed {
  const process = tab.process
  const env = Object.fromEntries(Object.entries(process?.env ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const { electron, chrome } = (process?.versions ?? {}) as { electron?: string, chrome?: string }
  return { env, identity: electron === undefined ? undefined : { electron, chrome: chrome ?? '' } }
}

/** Puts `given` in a frame of the tab. */
export function openIsolatedPage (frame: IsolatedFrame, given: IsolatedDocument): ShownPage {
  const { tab, report } = frame
  const document = tab.document
  if (document?.documentElement == null) throw refuse('webContents.loadURL', 'desktop-shell', 'a page runs in a frame of the tab\'s document, and this realm has no document.')
  const element = document.createElement('iframe')
  const [dom, painted, loaded] = [latch(), latch(), latch()]
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  let port: MessagePort | undefined
  /** Whether the document that last loaded has an agent. */
  let greeted = false
  let gone = false
  let count = 0
  let title = ''
  let icon: string | undefined
  let theme: string | undefined
  let hash = ''
  const waiting = new Map<number, { api: string, resolve: (value: unknown) => void, reject: (error: unknown) => void }>()
  const sending = new Map<number, AbortController>()
  const listeners = new Map<string, Set<(event?: unknown) => void>>()
  const fire = (type: string, event?: unknown): void => {
    for (const listener of [...listeners.get(type) ?? []]) { try { listener(event) } catch (error) { report(error) } }
  }
  const heard = {
    addEventListener: (type: string, listener: () => void) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)) },
    removeEventListener: (type: string, listener: () => void) => { listeners.get(type)?.delete(listener) }
  }
  const tell = (message: FromTab, transfer: Transferable[] = []): void => { port?.postMessage(message, transfer) }
  const connected = latch()
  const lost = (api: string): Error => refuse(api, 'desktop-shell', frame.runtime === undefined
    ? 'this page runs apart from the app, and only a page a build gave the Electron runtime can be asked for anything.'
    : 'this page runs apart from the app and does not answer: it went to another address, or the browser did not load the runtime script in it.')

  const at = (): URL => new URL(given.address)
  /** What the page answers to what `make` writes, for the member of `webContents` called `api`. */
  const ask = async (api: string, make: (id: number) => FromTab): Promise<unknown> => {
    await connected.promise
    if (port === undefined) throw lost(api)
    const id = ++count
    return await new Promise((resolve, reject) => {
      waiting.set(id, { api, resolve, reject })
      tell(make(id))
    })
  }
  /** The page's copy of itself: a text the tab draws as an image, in the size the tab knows the frame to have. */
  const picture: PictureSource = {
    apart: true,
    document,
    navigator: (tab as unknown as Window).navigator,
    get title () { return title },
    get url () { return page.location?.href ?? given.address },
    scale: () => (tab as unknown as Window).devicePixelRatio || 1,
    copy: async (paper) => {
      const { clientWidth: width, clientHeight: height } = element
      const given = await ask(paper === undefined ? 'webContents.capturePage' : 'webContents.printToPDF', (id) => ({ say: 'copy', id, paper }))
      const { svg, base } = (typeof given === 'object' && given !== null ? given : {}) as { svg?: unknown, base?: unknown }
      if (typeof svg !== 'string') throw new Error('The page answered with no copy of itself.')
      return { svg, width, height, base: typeof base === 'string' ? base : undefined }
    },
    rule: async () => readRule(await ask('webContents.printToPDF', (id) => ({ say: 'rule', id })))
  }
  const refuseFetch = async (): Promise<Response> => { throw NATIVE }
  const page = {
    [APP_ADDRESS]: (href: string) => href,
    location: {
      get href () { return hash === '' ? given.address : at().href.replace(/#.*$/s, '') + hash },
      get pathname () { return at().pathname },
      get search () { return at().search },
      get hash () { return hash || at().hash }
    },
    document: {
      get title () { return title },
      // What `webContents` reads of the head: the page says it, as it says its title.
      querySelector: (selector: string) => selector.includes('theme-color') && theme !== undefined ? { content: theme } : null,
      querySelectorAll: (selector: string) => selector.includes('icon') && icon !== undefined ? [{ href: icon }] : [],
      hasFocus: () => document.activeElement === element && document.hasFocus()
    },
    fetch: refuseFetch,
    eval: async (code: string): Promise<unknown> => await ask('webContents.executeJavaScript', (id) => ({ say: 'run', id, code })),
    open: (address: unknown) => openOutside(tab, address),
    focus: () => { element.focus(); tell({ say: 'focus' }) },
    /** The frame prints in a task of its own: the job has begun here as it is asked for, and ends when the frame says so. */
    print: () => {
      if (port === undefined) throw lost('webContents.print')
      fire('beforeprint')
      tell({ say: 'print' })
    },
    ...heard,
    /** The events of a page's own `navigation`, which a document with no origin does not have: `webContents` hears where the page goes by them. */
    navigation: heard,
    [PICTURE_SOURCE]: picture,
    [PAGE_INPUT]: (event: InputEvent) => {
      checkInput(event)
      const { type, keyCode, modifiers, x, y, button, clickCount, deltaX, deltaY, movementX, movementY } = event
      const sent = { type, keyCode, modifiers, x, y, button, clickCount, deltaX, deltaY, movementX, movementY }
      void connected.promise.then(() => { tell({ say: 'input', event: sent }) })
    },
    [PAGE_STYLE]: (css: string) => {
      const key = ++count
      void connected.promise.then(() => { tell({ say: 'style', key, css }) })
      return () => { tell({ say: 'unstyle', key }) }
    }
  } as unknown as RealmGlobal & { fetch: (request: Request) => Promise<Response>, open: (...args: unknown[]) => unknown, close?: () => void }
  const composed = compose(tab, given, frame.runtime, { key, node: frame.ipc === undefined ? undefined : nodeSeed(tab), address: given.address, proxied: frame.proxied?.() })
  // The page writes its requests on the port by hand if it likes, so its `connect-src` is held here.
  const policy = pagePolicy(composed.policies, given.address)
  const allows = (url: URL, redirected: boolean): boolean => /^(data|blob):$/.test(url.protocol) || policy.connect(url, redirected)
  const barred = (url: URL, redirected: boolean): void => { if (!allows(url, redirected)) throw new TypeError('Failed to fetch') }
  try { frame.network?.(page, given.origin, allows) } catch (error) { report(error) }

  const isOwn = (address: URL): boolean => `${address.protocol}//${address.host}` === given.origin

  /** Sends a request of the page's: the app's handler for an address it serves, read as CORS lets a page of `origin`, else as `network` sends it. */
  const send = async (asked: AskedRequest, signal: AbortSignal): Promise<Response> => {
    const { url, body, ...rest } = asked
    const to = new URL(url)
    barred(to, false)
    const table = frame.schemes?.()
    const handled = table?.handles(to) === true
    const own = isOwn(to)
    // What the app's handler passes on to the web takes the cookies the page's browser would: another origin's none, unless asked.
    const credentials = handled && !own && rest.credentials === 'same-origin' ? 'omit' : rest.credentials
    const request = new Request(url, { ...rest, credentials, headers: asked.headers.map(([name, value]): [string, string] => [name, value]), body: body === undefined ? null : body, signal })
    if (table === undefined || !handled) {
      const answer = await page.fetch(request)
      // The tab's own `fetch` follows redirects by itself: what came from a refused address is not handed over.
      if (answer.url !== '') barred(new URL(answer.url), true)
      return answer
    }
    // What the page wrote, which the question to another origin is about.
    const written = request.headers
    // As a browser does, it says who asks: to another origin, and to the page's own for a method that may change something.
    if (!own || (request.method !== 'GET' && request.method !== 'HEAD')) asPageRequest(request, given.origin)
    if (!own && request.mode !== 'no-cors') {
      const may = request.mode !== 'same-origin' && await mayCross({ method: request.method, headers: written, credentials: request.credentials === 'include' }, given.origin, async (headers) => {
        const question = new Request(url, { method: 'OPTIONS', redirect: 'manual', credentials: 'omit', signal })
        // A `Request` takes none of these from a page.
        asPageRequest(question, given.origin, headers)
        return await table.serve(question)
      })
      if (!may) throw new TypeError('Failed to fetch')
    }
    // A redirect of the app's handler may leave the page's origin: the answer is then judged as another origin's.
    let left = !own
    let named = given.origin
    const include = asked.credentials === 'include'
    const moved = async (next: URL, from: URL, answered: Headers | undefined, onward: Onward): Promise<void> => {
      barred(next, true)
      if (answered !== undefined) {
        // Once it has left the page's origin, a redirect must allow the page as an answer must.
        if (left && asked.mode === 'cors' && !allowsOrigin(answered, named, include)) throw new TypeError('Failed to fetch')
        if (taints(given.origin, from, next)) named = 'null'
      }
      left ||= !isOwn(next)
      // What no form could send is asked about at each address it is redirected to, as at the first.
      if (left && asked.mode === 'cors' && !await mayCross({ method: onward.method, headers: onward.headers, credentials: include }, named, onward.ask)) throw new TypeError('Failed to fetch')
    }
    const answer = await table.serve(request, undefined, undefined, { origin: given.origin, moved })
    if (!left) return answer
    if (asked.mode !== 'no-cors' && asked.mode !== 'same-origin' && allowsOrigin(answer.headers, named, include)) return exposed(answer, include)
    await answer.body?.cancel().catch(() => {})
    if (asked.mode === 'no-cors') return opaqueAnswer(globalThis)
    throw new TypeError('Failed to fetch')
  }
  const answerRequest = async (id: number, asked: AskedRequest): Promise<void> => {
    const controller = new AbortController()
    sending.set(id, controller)
    try {
      const answer = await send(asked, controller.signal)
      const { status, statusText, url, redirected, type, body } = answer
      const value: AskedAnswer = { status, statusText, headers: [...answer.headers], url, redirected, type, body: status === 0 ? null : body }
      tell({ say: 'answer', id, value }, value.body === null ? [] : [value.body as unknown as Transferable])
    } catch (error) {
      if (error === NATIVE) tell({ say: 'answer', id, value: { native: true } satisfies AskedAnswer })
      else tell({ say: 'answer', id, error: new TypeError(error instanceof Error ? error.message : 'Failed to fetch') })
    }
  }
  /** A script the page names, with the address its code came from; `false` where it does not meet `integrity`, or `undefined` where the frame is to ask the browser for it. */
  const scriptOf = async (address: string, integrity: string | undefined): Promise<AskedScript> => {
    const read = async (answer: Response): Promise<AskedScript> => {
      const bytes = new Uint8Array(await answer.arrayBuffer())
      return await meetsIntegrity(integrity, bytes) ? { code: new TextDecoder().decode(bytes), url: answer.url || address } : false
    }
    try {
      const to = new URL(address)
      const table = frame.schemes?.()
      if (table?.handles(to) !== true) {
        const answer = await page.fetch(new Request(address))
        return answer.ok ? await read(answer) : undefined
      }
      // The page can read what it is given here, so of the app's handler it is given code alone, and only the code a browser
      // would run it: a script the document was written with, one of its own origin, or one that allows its origin.
      // To another origin it is the page's request, which takes none of the app's cookies there, not one of the app's own.
      const request = new Request(address, isOwn(to) ? {} : { credentials: 'omit' })
      if (!isOwn(to)) asPageRequest(request, given.origin)
      const answer = await table.serve(request)
      const runs = composed.written.has(to.href) || isOwn(to) || allowsOrigin(answer.headers, given.origin, false)
      return answer.ok && runs && /\b(java|ecma)script\b/i.test(answer.headers.get('content-type') ?? '') ? await read(answer) : undefined
    } catch { return undefined }
  }

  /** A message of the page's `ipcRenderer`, sent on as the window's own. Answered on the port it came by: the document may have gone. */
  const relay = async ({ ipcRenderer }: IpcSide, data: FromRenderer, ports: readonly MessagePort[]): Promise<void> => {
    const from = port
    const channel = textOf(data.channel)
    const args = Array.isArray(data.args) ? data.args : []
    // What the bus refuses to carry, the agent has refused at the send: a page that writes such a message by hand hears nothing.
    try {
      if (data.say === 'send') ipcRenderer.send(channel, ...args)
      else if (data.say === 'post') ipcRenderer.postMessage(channel, args[0], [...ports])
    } catch {}
    if (data.say !== 'invoke') return
    let answer: FromTab
    try { answer = { say: 'answer', id: data.id, value: await ipcRenderer.invoke(channel, ...args) } } catch (error) { answer = { say: 'answer', id: data.id, error } }
    if (port === from) tell(answer)
  }

  /** Says that the page goes to `url`, and answers whether the app lets it. */
  const leaves = (url: string, inPlace: boolean): boolean => {
    let stopped = false
    fire('navigate', { destination: { url, sameDocument: inPlace }, hashChange: inPlace, downloadRequest: null, navigationType: 'push', preventDefault: () => { stopped = true } })
    return !stopped && !gone
  }
  /**
   * The page's window goes to `address`, where a browser lets a page of another site go: the web, and a scheme the app
   * serves. A `data:` page may be given more than another site's (`ipc`), so only main leads a window to one. A mail
   * address is the browser's to open.
   */
  const go = (address: string, asked?: AskedForm): void => {
    let to: URL
    try { to = new URL(address) } catch { return }
    if (NEVER.has(to.protocol)) return
    if (to.protocol === 'mailto:') { if (leaves(to.href, false)) openOutside(tab, address) }
    else {
      const served = frame.schemes?.()?.handles(to) === true
      if ((!served && !/^https?:$/.test(to.protocol)) || !leaves(to.href, false)) return
      if (asked === undefined) frame.go?.(to.href)
      // The browser takes another site's page nothing to post.
      else if (!served) report(refuse('webContents.loadURL', 'desktop-shell', `a form of the page posts to '${to.href}': of an isolated page, only an address the app's protocol serves is given what a form posts.`))
      else frame.go?.(to.href, postedOf(asked))
    }
  }
  /**
   * Runs `run` once the person is seen at the page. The page may say by hand what only they do, so it counts where the tab
   * sees them too: the frame has the keyboard, or they pressed something in the tab just now with the pointer over the frame
   * (a frame the browser runs in a process of its own takes the keyboard with the tab still naming the frame that had it
   * before). Either shows some time after the page hears it, with no event here.
   */
  const whenAtThePage = (run: () => void, tries = 25): void => {
    if (gone) return
    const person = (tab as { navigator?: { userActivation?: { isActive: boolean } } }).navigator?.userActivation?.isActive === true && element.matches(':hover')
    if (person || document.activeElement === element) run()
    else if (tries > 0) setTimeout(() => { whenAtThePage(run, tries - 1) }, 20)
  }
  const open = (address: string, name: string, features: string): void => {
    // A browser refuses a page of another site an address it cannot read, or one of these, before it asks anybody.
    // It is read as a browser reads it, which drops leading spaces and inner tabs and line breaks.
    if (address !== '') {
      let to: URL
      try { to = new URL(address) } catch { return }
      if (to.protocol === 'file:' || to.protocol === 'javascript:') return
    }
    if (OWN_TARGETS.has(name.toLowerCase())) go(address)
    else page.open(address, name, features)
  }

  const hear = ({ data, ports }: MessageEvent<FromFrame>): void => {
    if (gone || typeof data !== 'object' || data === null) return
    switch (data.say) {
      case 'dom': dom.open(); break
      case 'painted': painted.open(); break
      case 'loaded': loaded.open(); fire('load'); break
      case 'printed': fire('afterprint'); break
      case 'title':
        title = textOf(data.title)
        icon = typeof data.icon === 'string' ? data.icon : undefined
        theme = typeof data.theme === 'string' ? data.theme : undefined
        fire('orivon-title')
        break
      case 'copied': {
        const copy = textContents(textOf(data.text), textOf(data.html))
        // It becomes what the app reads as the person's clipboard.
        whenAtThePage(() => { MIRRORS.get(tab)?.copied(copy) })
        break
      }
      case 'hash': {
        const now = textOf(data.hash)
        // It ends the address the app knows the page by, and may not lengthen the rest of it.
        if ((now !== '' && !now.startsWith('#')) || now === hash) break
        leaves(at().href.replace(/#.*$/s, '') + now, true)
        hash = now
        fire('hashchange')
        fire('currententrychange', { navigationType: 'push' })
        break
      }
      case 'close': page.close?.(); break
      case 'open': open(textOf(data.url), textOf(data.name), textOf(data.features)); break
      case 'go': go(textOf(data.url), typeof data.posted === 'object' && data.posted !== null ? data.posted : undefined); break
      case 'reload': if (frame.reload === undefined) tell({ say: 'again' }); else frame.reload(); break
      case 'pressed': whenAtThePage(() => { fire('pointerdown', { composedPath: () => [] }) }); break
      case 'stop': sending.get(data.id)?.abort(); break
      case 'send': case 'post': case 'invoke':
        if (frame.ipc !== undefined) void relay(frame.ipc, data, ports)
        break
      case 'ask':
        if ('request' in data) void answerRequest(data.id, data.request)
        else void scriptOf(textOf(data.script), typeof data.integrity === 'string' ? data.integrity : undefined).then((value) => { tell({ say: 'answer', id: data.id, value }) })
        break
      case 'answer': {
        const held = waiting.get(data.id)
        waiting.delete(data.id)
        if ('error' in data) held?.reject(data.error)
        else held?.resolve(data.value)
      }
    }
  }
  const letGo = (): void => {
    port?.close()
    port = undefined
    for (const { api, reject } of waiting.values()) reject(lost(api))
    waiting.clear()
    for (const controller of sending.values()) controller.abort()
    sending.clear()
  }
  const greet = (event: MessageEvent): void => {
    if (gone || (event.data as Record<string, unknown> | null)?.[HELLO] !== key || greeted) return
    const [given] = event.ports
    if (given === undefined) return
    // A document of the frame's that comes after the first (a reload of its own) has an agent of its own.
    letGo()
    greeted = true
    port = given
    port.onmessage = hear
    connected.open()
  }
  frame.ipc?.relay((channel, args, ports) => { tell({ say: 'message', channel, args }, ports as Transferable[]) })
  element.addEventListener('load', () => {
    // The agent says so before its document has loaded: one that loaded without a word has none.
    if (!greeted) {
      letGo()
      for (const each of [connected, dom, painted, loaded]) each.open()
    }
    greeted = false
  })

  frame.lay(element)
  element.setAttribute('sandbox', ISOLATED_SANDBOX)
  element.setAttribute('srcdoc', composed.text)
  document.documentElement.appendChild(element)
  // The document comes in a later task, so nothing has run in the frame yet.
  if (element.contentWindow !== null) keepMessagesApart(tab, element.contentWindow, greet)
  return {
    element,
    global: page,
    host: {
      held: false,
      release: () => {},
      whenDomReady: async () => { await dom.promise },
      whenPainted: async () => { await painted.promise },
      whenLoaded: async () => { await loaded.promise },
      paint: () => {},
      showError: report
    },
    gone: () => {
      if (gone) return
      gone = true
      frame.ipc?.relay(undefined)
      letGo()
    }
  }
}
