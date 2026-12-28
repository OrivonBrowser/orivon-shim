// The first script of an isolated frame's document (`isolated-page.ts`): it runs the page's own scripts, answers main's
// `executeJavaScript`, and hands on to the tab what a page of a window asks of its browser.
//
// The frame's document has an origin of its own, so it reaches nothing of the app's, and the policy it inherits from the
// site lets a script of the site load there and `eval` run. So the runtime script, which is a file of the site, is the
// document's first script, and in such a frame its first module (`isolated-start.ts`) starts this agent and stops: none
// of the runtime is evaluated. The page's scripts are held by type and run by the page host in their order, an inline one
// by `eval`, one with an address by the code the tab gets for it. Its `on...` attributes run the same way
// (`isolated-handlers.ts`), and what any of this code writes to `location` goes to the tab (`isolated-location.ts`).
//
// Requests to an http or https address or a scheme of the app's go to the tab, which sends them as a page of the
// frame's origin; `data:` and `blob:` are the frame's own.

import { ISOLATED_ATTRIBUTE, HELLO, type AgentOptions, type AskedAnswer, type AskedForm, type AskedScript, type FromFrame, type FromTab } from './isolated-channel.js'
import { evaluateHeld } from './held-script.js'
import { addStyle } from './insert-css.js'
import { runAttributes } from './isolated-handlers.js'
import { createInputSender, type InputRealm } from './input-events.js'
import { createIsolatedNode } from './isolated-ipc.js'
import { bindBundledNames } from './preload-file.js'
import { placeLocation, renameLocation } from './isolated-location.js'
import { otherOriginXhr } from './other-origins-xhr.js'
import { createMirror } from './clipboard-mirror.js'
import { copyOfPage, type CopyDeps } from './page-copy.js'
import { createPageHost, freshScript } from './page-hold.js'
import { pagePolicy } from './page-policy.js'
import { createReader } from './page-read.js'
import { pageRule, paperCopy } from './print-paper.js'
import { installProxyPage, refuseProxiedSockets } from './proxy-page.js'
import type { ProxyRoute } from './proxy-route.js'
import { isImplicitlyBypassed } from './proxy-rules.js'
import type { BootConfig } from './boot-contract.js'
import type { RealmGlobal, RuntimeSeed } from './seams.js'
import { OWN_TARGETS } from './window-open.js'

type View = Window & typeof globalThis

/** The tag that starts the agent, where `view` is running it. */
export function isolatedTag (view: View): HTMLScriptElement | undefined {
  const tag = view.document?.currentScript
  return tag?.hasAttribute(ISOLATED_ATTRIBUTE) === true ? tag as HTMLScriptElement : undefined
}

/**
 * Whether the runtime script stops here, its tag having asked for the agent. The agent evaluates the page's inline scripts,
 * which the site's policy refuses, so it starts only in a document with an origin of its own: any document of the site's
 * can write the tag.
 */
export function agentOnly (view: View, start: (view: View, tag: HTMLScriptElement) => void = startIsolatedAgent): boolean {
  const tag = isolatedTag(view)
  if (tag === undefined) return false
  if (view.origin === 'null') start(view, tag)
  return true
}

export function startIsolatedAgent (view: View, tag: HTMLScriptElement): void {
  const { document } = view
  const { key, node: seed, address: known, policies, scripts, proxied } = JSON.parse(tag.getAttribute(ISOLATED_ATTRIBUTE) ?? '{}') as AgentOptions
  tag.remove()
  const policy = pagePolicy(policies ?? [], known)
  const handlers = scripts !== false && policy.attributes()
  const javascript = scripts !== false && policy.javascriptAddress()
  const { port1: port, port2 } = new view.MessageChannel()
  view.parent.postMessage({ [HELLO]: key }, '*', [port2])
  const tell = (message: FromFrame, transfer: Transferable[] = []): void => { port.postMessage(message, transfer) }
  /** The page goes in a later task, as in a browser: what main asked of it in this one is answered first. */
  const depart = (message: FromFrame): void => { view.setTimeout(() => { tell(message) }, 0) }

  let asked = 0
  const waiting = new Map<number, { resolve: (value: unknown) => void, reject: (error: unknown) => void }>()
  const answerTo = (id: number): Promise<unknown> => new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }) })
  const styles = new Map<number, () => void>()
  const input = createInputSender(() => view as unknown as InputRealm)
  const node = seed === undefined
    ? undefined
    : createIsolatedNode(view as unknown as RealmGlobal, { tell, ask: async (make) => { const id = ++asked; tell(make(id)); return await answerTo(id) } }, seed)
  // Plain assignments, as Electron's are: the page may replace them.
  if (node !== undefined) {
    const module = { exports: {} as unknown }
    Object.assign(view, { require: node.require, module, exports: module.exports })
  }

  /** Answers what the tab asked for with what `work` makes, or fails with. */
  const reply = async (id: number, work: () => unknown): Promise<void> => {
    try {
      const value = await work()
      try { tell({ say: 'answer', id, value }) } catch { tell({ say: 'answer', id, error: new Error('An object could not be cloned.') }) }
    } catch (error) {
      try { tell({ say: 'answer', id, error }) } catch { tell({ say: 'answer', id, error: new Error(String(error)) }) }
    }
  }

  port.onmessage = ({ data, ports }: MessageEvent<FromTab>): void => {
    if (data.say === 'message') node?.heard(data.channel, data.args, ports)
    else if (data.say === 'run') {
      void reply(data.id, () => {
        bindBundledNames(view, data.code)
        return (view.eval as (code: string) => unknown)(renameLocation(data.code))
      })
    }
    else if (data.say === 'copy') {
      void reply(data.id, async () => {
        const { svg, base } = data.paper === undefined ? await copyOfPage(readable()) : await paperCopy(readable(), data.paper)
        return { svg: await svg, base }
      })
    } else if (data.say === 'rule') void reply(data.id, () => ({ ...pageRule(view), base: document.baseURI }))
    else if (data.say === 'style') {
      const remove = addStyle(view as unknown as RealmGlobal, data.css)
      if (remove !== undefined) styles.set(data.key, remove)
    } else if (data.say === 'unstyle') {
      styles.get(data.key)?.()
      styles.delete(data.key)
    } else if (data.say === 'print') {
      view.print()
      tell({ say: 'printed' })
    } else if (data.say === 'focus') view.focus()
    else if (data.say === 'input') input.send(data.event)
    else if (data.say === 'again') view.location.reload()
    else if (data.say === 'answer') {
      const held = waiting.get(data.id)
      waiting.delete(data.id)
      if ('error' in data) held?.reject(data.error)
      else held?.resolve(data.value)
    }
  }

  // ---- what the page asks of its window

  // Plain assignments, as the window model's own are: the page may replace them.
  view.open = ((url?: unknown, name?: unknown, features?: unknown) => {
    const text = (value: unknown): string => value === undefined || value === null ? '' : String(value)
    let address = text(url)
    if (address !== '') { try { address = new view.URL(address, document.baseURI).href } catch {} }
    if (OWN_TARGETS.has(text(name).toLowerCase())) depart({ say: 'go', url: address })
    else tell({ say: 'open', url: address, name: text(name), features: text(features) })
    return null
  }) as typeof view.open
  view.close = () => { tell({ say: 'close' }) }

  // A document with no base of its own has one nothing is read against (`isolated-page.ts`).
  placeLocation(view, {
    address: known,
    base: () => document.baseURI === 'about:blank' ? undefined : document.baseURI,
    go: (url) => { depart({ say: 'go', url }) },
    reload: () => { depart({ say: 'reload' }) }
  })
  const lead = (url: string, target: string, posted?: AskedForm): void => {
    if (target === '' || OWN_TARGETS.has(target.toLowerCase())) depart({ say: 'go', url, posted })
    else if (posted === undefined) tell({ say: 'open', url, name: target, features: '' })
    else view.reportError(new view.Error(`A form of this page posts to a window of its own at '${url}', which this runtime does not carry.`))
  }
  const follow = (event: Event, address: string, target: string): void => {
    let url: URL
    try { url = new view.URL(address, document.baseURI) } catch { return }
    if (url.protocol === 'javascript:' && javascript) {
      event.preventDefault()
      try { (view.eval as (code: string) => unknown)(renameLocation(decodeURIComponent(url.href.slice('javascript:'.length)))) } catch (error) { view.reportError(error) }
      return
    }
    if (/^(javascript|vbscript|data|blob|about):$/.test(url.protocol)) return
    event.preventDefault()
    lead(url.href, target)
  }
  // On the window, in the bubble phase: after every listener of the page, so a click the page handled is its own.
  view.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return
    const link = (event.composedPath()[0] as Element | undefined)?.closest?.('a[href], area[href]') as HTMLAnchorElement | null | undefined
    if (link === null || link === undefined || link.hasAttribute('download')) return
    const written = link.getAttribute('href') ?? ''
    if (written.trim().startsWith('#')) {
      // The document has a `<base>` (`isolated-page.ts`), for whose address the browser would leave the page.
      event.preventDefault()
      view.location.hash = written.trim()
      return
    }
    follow(event, written, link.target)
  })
  /** Sends `form`, as its `button` says where that says otherwise. */
  const sendForm = (form: HTMLFormElement, button: HTMLElement | null): void => {
    const said = (name: string): string => button?.getAttribute(`form${name}`) ?? form.getAttribute(name) ?? ''
    const action = said('action').trim()
    let url: URL
    try { url = new view.URL(action === '' ? known : action, document.baseURI) } catch { return }
    // Asked here: the browser asks it as it navigates, which a form sent for the page never does.
    if (!policy.submits(url)) {
      view.console.warn(`Refused to send a form to '${url.href}': it violates the Content Security Policy of the page.`)
      return
    }
    const fields = [...new view.FormData(form, button).entries()]
    if (said('method').toLowerCase() === 'post') {
      lead(url.href, said('target'), { fields, kind: said('enctype').toLowerCase() })
      return
    }
    url.search = new view.URLSearchParams(fields.map(([name, value]) => [name, typeof value === 'string' ? value : value.name])).toString()
    lead(url.href, said('target'))
  }
  view.addEventListener('submit', (event) => {
    const button = event.submitter
    const form = event.target as HTMLFormElement
    // The browser closes the form's dialog.
    if (event.defaultPrevented || (button?.getAttribute('formmethod') ?? form.getAttribute('method') ?? '').toLowerCase() === 'dialog') return
    event.preventDefault()
    sendForm(form, button)
  })
  // It fires no `submit`.
  view.HTMLFormElement.prototype.submit = function submit (this: HTMLFormElement): void { sendForm(this, null) }
  view.addEventListener('pointerdown', (event) => { if (event.isTrusted) tell({ say: 'pressed' }) }, true)
  view.addEventListener('hashchange', () => { tell({ say: 'hash', hash: view.location.hash }) })
  // What the person copies or pastes here is on the clipboard main reads.
  const clipboard = createMirror({ document, navigator: view.navigator, writing: () => false })
  clipboard.onReplaced(() => { tell({ say: 'copied', text: String(clipboard.read().get('text/plain') ?? ''), html: String(clipboard.read().get('text/html') ?? '') }) })

  // ---- the page's requests

  /** Whether the tab sends a request to `url`. */
  const takes = (url: URL): boolean => !/^(data|blob|about):$/.test(url.protocol)
  const resolve = (input: unknown): URL | undefined => {
    try { return new view.URL(input instanceof view.Request ? input.url : String(input), document.baseURI) } catch { return undefined }
  }
  const native = view.fetch
  const send = async (request: Request): Promise<Response> => {
    const { url, method, mode, credentials, redirect, signal } = request
    if (signal.aborted) throw signal.reason
    const body = method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer()
    const id = ++asked
    const stop = (): void => { tell({ say: 'stop', id }) }
    const stopped = new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => { stop(); reject(signal.reason) }, { once: true }) })
    stopped.catch(() => {})
    const answered = answerTo(id)
    tell({ say: 'ask', id, request: { url, method, headers: [...request.headers], body, mode, credentials, redirect } })
    let answer: AskedAnswer
    try { answer = await Promise.race([answered, stopped]) as AskedAnswer } catch (error) { throw signal.aborted ? signal.reason : new view.TypeError((error as Error).message) }
    if (answer.native === true) return await native.call(view, new view.Request(url, { method, headers: [...request.headers], body: body ?? null, mode, credentials, redirect, signal }))
    const hidden = answer.status === 0
    const response = new view.Response(answer.body, hidden ? {} : { status: answer.status, statusText: answer.statusText, headers: answer.headers.map(([name, value]): [string, string] => [name, value]) })
    const fields: Record<string, unknown> = { url: answer.url, redirected: answer.redirected, type: answer.type, ...(hidden ? { status: 0, ok: false } : {}) }
    // orivon:locked-global -- `response` is the `Response` the page is handed, never a page global; configurable
    for (const [name, value] of Object.entries(fields)) Object.defineProperty(response, name, { configurable: true, value })
    return response
  }
  view.fetch = function fetch (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = resolve(input)
    if (url === undefined || !takes(url)) return native.call(view, input, init)
    return (async () => await send(new view.Request(input instanceof view.Request ? input : url.href, init)))()
  }
  const { fetch } = view
  /** The page as a copy of it is made: of what an address holds, what the page may read. */
  const readable = (): CopyDeps => ({ view, read: createReader({ page: async (url, init) => await fetch.call(view, url, init) }) })
  // What the frame sends itself goes around the session's proxy, so under one it is carried to the tab or refused.
  const around = (url: URL): boolean => proxied === true && /^(https?|wss?):$/.test(url.protocol) && !isImplicitlyBypassed(url)
  const warn = (message: string): void => { view.console.warn(message) }
  view.XMLHttpRequest = otherOriginXhr(view.XMLHttpRequest, { resolve, takes, send, refuses: around, warn, realm: view })
  if (proxied === true) {
    installProxyPage(view, { route: () => ({ applies: around }) as ProxyRoute, send: async (_url, request) => await view.fetch(request), warn })
    refuseProxiedSockets(view, around, warn)
  }

  // ---- the page's scripts, and how far it has loaded

  const runScript = async (held: HTMLScriptElement): Promise<void> => {
    const fire = (type: 'load' | 'error'): void => { held.dispatchEvent(new view.Event(type)) }
    const src = held.getAttribute('src')
    if (scripts === false) return
    const nonce = held.nonce || held.getAttribute('nonce') || ''
    try {
      if (src === null) {
        if (await policy.inline(nonce, held.textContent ?? '')) evaluateHeld(view, held, renameLocation(held.textContent ?? ''), 'inline')
        else view.console.warn('Refused to run an inline script: it violates the Content Security Policy of the page.')
        return
      }
      const url = resolve(src)
      if (url === undefined || !policy.external(url, nonce, held.getAttribute('integrity'))) { fire('error'); return }
      const id = ++asked
      const integrity = held.getAttribute('integrity') ?? undefined
      const got = (takes(url) ? await (tell({ say: 'ask', id, script: url.href, integrity }), answerTo(id)) : undefined) as AskedScript
      // `false`: what the address answered is not what the page pinned. A redirect may lead only where the policy takes.
      if (got === false || (got !== undefined && got.url !== url.href && !policy.external(new URL(got.url), nonce, held.getAttribute('integrity'), true))) { fire('error'); return }
      if (got !== undefined) {
        evaluateHeld(view, held, renameLocation(got.code), url.href)
        fire('load')
        return
      }
      // Nothing the tab could get: the browser asks for it, under the site's policy.
      const fresh = freshScript(document, held)
      const ran = new Promise<void>((resolve) => { for (const type of ['load', 'error']) fresh.addEventListener(type, () => { resolve() }, { once: true }) })
      held.replaceWith(fresh)
      await ran
    } catch (error) {
      view.reportError(error)
      if (src !== null) fire('error')
    }
  }

  const pageSeed = { orivon: undefined, config: { preload: null } as BootConfig, global: view, task: (then: () => void) => { view.setTimeout(then, 0) }, report: (error: unknown) => { view.reportError(error) } }
  const host = createPageHost(pageSeed as unknown as Omit<RuntimeSeed, 'page'>, { runScript })
  let shown = ''
  const title = (): void => {
    const { title } = document
    const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon" i]')?.href
    const theme = document.querySelector<HTMLMetaElement>('meta[name="theme-color" i]')?.content
    const now = JSON.stringify([title, icon, theme])
    if (shown === now) return
    shown = now
    tell({ say: 'title', title, icon, theme })
  }
  void host.whenDomReady().then(() => {
    title()
    new view.MutationObserver(title).observe(document.head ?? document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'rel', 'content', 'name'] })
    tell({ say: 'dom' })
  })
  if (handlers) runAttributes(view, host.whenDomReady())
  void host.whenPainted().then(() => { tell({ say: 'painted' }) })
  void host.whenLoaded().then(() => { title(); tell({ say: 'loaded' }) })
  host.release()
}
