// The `chrome` object of an extension's context. A content script has what Chrome gives one (`runtime`, `storage`,
// `i18n`); the background and the extension's pages also `tabs`, `scripting`, `management` and `extension`. Every
// method answers a promise, or calls the callback it is given with `runtime.lastError` set for a failure.

import type { ExtensionEnv, Contents, Loaded, PageTarget, Registered } from './host.js'
import { chromeEvent, connect, copyFor, fire, newContext, sendMessage, type Context } from './hub.js'
import { matchPattern, readMessages } from './manifest.js'
import { matches, worldOf } from './inject.js'
import { webRequestOf } from './web-request.js'

const EXTENSION_ID = /^[a-p]{32}$/

/** The parts of a context's `chrome.runtime` that are set from outside. */
interface Runtime { lastError?: { message: string } | undefined }

const runtimes = new WeakMap<Context, Runtime>()

/** Calls `run` with `chrome.runtime.lastError` set to `message`, as a callback hears a failure. */
export function withLastError (context: Context, message: string, run: () => void): void {
  const runtime = runtimes.get(context)
  if (runtime !== undefined) runtime.lastError = { message }
  try { run() } finally { if (runtime !== undefined) delete runtime.lastError }
}

/** A method that answers a promise, or its last argument's callback, with what it answers copied into the context. */
function method (context: Context, run: (...args: any[]) => unknown): (...args: unknown[]) => unknown {
  return (...args: unknown[]): unknown => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() as (value?: unknown) => void : undefined
    const answer = Promise.resolve().then(async () => copyFor(context, await run(...args)))
    if (callback === undefined) return answer
    void answer.then(
      (value) => { context.task(() => { try { callback(value) } catch (error) { context.report(error) } }) },
      (error: unknown) => { context.task(() => { withLastError(context, (error as Error).message, () => { try { callback() } catch (thrown) { context.report(thrown) } }) }) })
    return undefined
  }
}

const unavailable = (area: string): never => { throw new Error(`"${area}" is not available in this instance of Chrome`) }

const originOf = (address: string): string => { try { const url = new URL(address); return url.origin === 'null' ? `${url.protocol}//` : url.origin } catch { return address } }

/** The `Tab` of a `webContents`, with Electron's fields. */
/** The page shown is the active one; `active` is what a query says, as a sender's tab says `false` in Electron. */
export function tabOfContents (contents: Contents, active = false): Record<string, unknown> {
  return {
    active, audible: false, autoDiscardable: false, discarded: false, frozen: false, groupId: 0, highlighted: false,
    id: contents.id, incognito: false, index: 0, lastAccessed: 0, mutedInfo: { muted: contents.isAudioMuted?.() === true, reason: 'user' },
    pinned: false, selected: false, splitViewId: -1, title: contents.getTitle(), url: contents.getURL(), windowId: 0
  }
}

export function contentContext (env: ExtensionEnv, loaded: Loaded, page: PageTarget): Context {
  const realm = page.realm as unknown as { JSON: JSON }
  const context = newContext({
    kind: 'content',
    json: () => realm.JSON,
    task: env.task,
    report: env.report,
    tab: page.contents.id,
    frameId: page.frameId,
    ready: Promise.resolve(),
    sender: () => ({
      id: loaded.extension.id,
      url: page.url(),
      origin: originOf(page.url()),
      tab: tabOfContents(page.contents),
      frameId: page.frameId,
      documentId: `${String(page.contents.id)}.${String(page.frameId)}`,
      documentLifecycle: 'active'
    })
  })
  loaded.contexts.add(context)
  return context
}

/** The contexts a message of `from` with no tab goes to: the background and the extension's own pages. */
const peers = (loaded: Loaded, from: Context): Context[] => [...loaded.contexts].filter((context) => context !== from && context.kind !== 'content')

const inTab = (loaded: Loaded, tab: number, frameId?: unknown): Context[] => [...loaded.contexts].filter((context) =>
  context.kind === 'content' && context.tab === tab && (typeof frameId !== 'number' || context.frameId === frameId))

/** What `tabs.sendMessage` and `tabs.connect` say the sender of a background message is. */
function extensionSender (loaded: Loaded): Record<string, unknown> {
  return { id: loaded.extension.id, url: loaded.extension.url, origin: loaded.extension.url.slice(0, -1) }
}

function runtimeOf (env: ExtensionEnv, loaded: Loaded, context: Context): Record<string, unknown> {
  const { id, url, manifest, version } = loaded.extension
  const runtime: Runtime & Record<string, unknown> = {
    id,
    dynamicId: id,
    getManifest: () => copyFor(context, manifest),
    getURL: (path: unknown) => url + String(path ?? '').replace(/^\//, ''),
    getVersion: () => version,
    onMessage: chromeEvent(context.message),
    onConnect: chromeEvent(context.connect),
    sendMessage: (...args: unknown[]) => {
      const callback = typeof args.at(-1) === 'function' ? args.pop() as (value?: unknown) => void : undefined
      const [first, second] = args
      const addressed = typeof first === 'string' && EXTENSION_ID.test(first) && args.length > 1
      if (addressed && first !== id) return method(context, () => { throw new Error('Could not establish connection. Receiving end does not exist.') })(...callback === undefined ? [] : [callback])
      const message = addressed ? second : first
      return method(context, async () => await sendMessage(context, peers(loaded, context), message))(...callback === undefined ? [] : [callback])
    },
    connect: (...args: unknown[]) => {
      const info = args.find((each) => typeof each === 'object' && each !== null) as { name?: unknown } | undefined
      return connect(context, peers(loaded, context), String(info?.name ?? ''), withLastError)
    }
  }
  runtimes.set(context, runtime)
  if (context.kind === 'content') return runtime
  const events = (name: string): void => {
    const listeners = new Set<Function>()
    runtime[name] = chromeEvent(listeners)
    ;(context as unknown as Record<string, Set<Function>>)[name] = listeners
  }
  for (const name of ['onInstalled', 'onStartup', 'onSuspend', 'onSuspendCanceled']) events(name)
  runtime['getPlatformInfo'] = method(context, () => ({ os: 'linux', arch: 'x86-64', nacl_arch: 'x86-64' }))
  // The window itself, never a copy: a manifest of version 3 has a service worker and no page.
  runtime['getBackgroundPage'] = (callback?: (page: unknown) => void): unknown => {
    if (callback === undefined) return Promise.resolve(loaded.backgroundWindow ?? null)
    context.task(() => { callback(loaded.backgroundWindow ?? null) })
    return undefined
  }
  runtime['reload'] = () => { loaded.reload() }
  return runtime
}

function storageOf (loaded: Loaded, context: Context): Record<string, unknown> {
  const anywhere = new Set<Function>()
  const local = new Set<Function>()
  loaded.dispose.push(loaded.store.onChange((changes) => {
    if (context.dead) return
    context.task(() => {
      fire(context, anywhere, copyFor(context, changes), 'local')
      fire(context, local, copyFor(context, changes))
    })
  }))
  const area = (name: string): Record<string, unknown> => Object.fromEntries(['get', 'set', 'remove', 'clear', 'getBytesInUse']
    .map((each) => [each, method(context, () => unavailable(name))]))
  return {
    local: {
      get: method(context, (keys) => loaded.store.get(keys)),
      set: method(context, (items) => { loaded.store.set(items as Record<string, unknown>) }),
      remove: method(context, (keys) => { loaded.store.remove(keys) }),
      clear: method(context, () => { loaded.store.clear() }),
      getBytesInUse: method(context, (keys) => loaded.store.bytesInUse(keys)),
      onChanged: chromeEvent(local)
    },
    sync: area('sync'),
    managed: area('managed'),
    session: area('session'),
    onChanged: chromeEvent(anywhere)
  }
}

function i18nOf (env: ExtensionEnv, loaded: Loaded, context: Context): Record<string, unknown> {
  let messages: Map<string, any> | undefined
  return {
    getUILanguage: () => env.language(),
    getAcceptLanguages: method(context, () => [env.language()]),
    getMessage: (name: unknown, substitutions?: unknown) => {
      messages ??= readMessages(env.files, loaded.extension.path, loaded.extension.manifest, env.language())
      if (name === '@@extension_id') return loaded.extension.id
      if (name === '@@ui_locale') return env.language().replace('-', '_')
      const entry = messages.get(String(name).toLowerCase())
      if (entry === undefined) return ''
      const given = Array.isArray(substitutions) ? substitutions.map(String) : substitutions === undefined ? [] : [String(substitutions)]
      const holders = entry.placeholders as Record<string, { content: string }> | undefined
      return String(entry.message)
        .replace(/\$(\w+)\$/g, (whole, key: string) => Object.entries(holders ?? {}).find(([each]) => each.toLowerCase() === key.toLowerCase())?.[1].content ?? whole)
        .replace(/\$(\d)/g, (_whole, at: string) => given[Number(at) - 1] ?? '')
        .replace(/\$\$/g, '$')
    }
  }
}

/** The contents a `tabId` of the extension's session names. */
function contentsOfTab (env: ExtensionEnv, loaded: Loaded, tabId: unknown): Contents {
  const found = env.contentsOf(loaded.session).find((contents) => contents.id === tabId)
  if (found === undefined) throw new Error(`No tab with id: ${String(tabId)}.`)
  return found
}

interface Injection {
  readonly target?: { readonly tabId?: unknown, readonly frameIds?: readonly unknown[], readonly allFrames?: unknown }
  readonly files?: readonly string[]
  readonly func?: Function
  readonly function?: Function
  readonly code?: string
  readonly args?: readonly unknown[]
  readonly css?: string
  readonly world?: unknown
}

/** The pages of `contents` an injection reaches: its top one, `frameIds` or every frame. */
function targets (env: ExtensionEnv, loaded: Loaded, contents: Contents, target: Injection['target']): PageTarget[] {
  const pages = env.pagesOf(contents)
  if (target?.frameIds !== undefined) return pages.filter((page) => target.frameIds!.includes(page.frameId))
  return target?.allFrames === true ? pages : pages.slice(0, 1)
}

/** `scripting.executeScript` and `tabs.executeScript`: each page's frame id and the value of the last statement or the function. */
async function execute (env: ExtensionEnv, loaded: Loaded, contents: Contents, injection: Injection): Promise<Array<{ frameId: number, documentId: string, result: unknown }>> {
  const func = injection.func ?? injection.function
  const code = injection.code ?? (func !== undefined
    ? `(${String(func)}).apply(null, ${JSON.stringify(injection.args ?? [])})`
    : (injection.files ?? []).map((name) => {
        const text = env.files.read(`${loaded.extension.path}/${name}`)
        if (text === undefined) throw new Error(`Could not load file: '${name}'.`)
        return text
      }).join('\n;\n'))
  const results = []
  for (const page of targets(env, loaded, contents, injection.target)) {
    const value = injection.world === 'MAIN'
      ? await (page.realm as unknown as { eval: (code: string) => unknown }).eval(code)
      : await worldOf(env, loaded, page).run(code)
    results.push({ frameId: page.frameId, documentId: `${String(contents.id)}.${String(page.frameId)}`, result: value === undefined ? null : value })
  }
  return results
}

const removers = new WeakMap<object, Map<string, () => void>>()

function cssOf (env: ExtensionEnv, loaded: Loaded, injection: Injection): string {
  return injection.css ?? (injection.files ?? []).map((name) => env.files.read(`${loaded.extension.path}/${name}`) ?? '').join('\n')
}

async function styleInto (env: ExtensionEnv, loaded: Loaded, contents: Contents, injection: Injection, remove: boolean): Promise<void> {
  const css = cssOf(env, loaded, injection)
  const { addStyle } = await import('../insert-css.js')
  for (const page of targets(env, loaded, contents, injection.target)) {
    let kept = removers.get(page.realm as object)
    if (kept === undefined) { kept = new Map(); removers.set(page.realm as object, kept) }
    if (remove) { kept.get(css)?.(); kept.delete(css) } else {
      const off = addStyle(page.realm, css)
      if (off !== undefined) kept.set(css, off)
    }
  }
}

function registeredOf (script: Record<string, any>): Registered {
  if (typeof script['id'] !== 'string') throw new Error('Content script is missing required property id.')
  for (const pattern of script['matches'] ?? []) {
    const read = matchPattern(String(pattern))
    if (typeof read === 'string') throw new Error(`Invalid value for matches: ${read}`)
  }
  return {
    id: script['id'],
    matches: script['matches'] ?? [],
    excludeMatches: script['excludeMatches'] ?? [],
    js: script['js'] ?? [],
    css: script['css'] ?? [],
    runAt: script['runAt'] ?? 'document_idle',
    allFrames: script['allFrames'] === true,
    world: script['world'] === 'MAIN' ? 'MAIN' : 'ISOLATED',
    matchAboutBlank: script['matchOriginAsFallback'] === true
  }
}

function scriptingOf (env: ExtensionEnv, loaded: Loaded, context: Context): Record<string, unknown> {
  const tab = (injection: Injection): Contents => contentsOfTab(env, loaded, injection.target?.tabId)
  const listed = (filter?: { ids?: readonly string[] }): Registered[] => [...loaded.registered.values()].filter((each) => filter?.ids === undefined || filter.ids.includes(each.id))
  return {
    executeScript: method(context, async (injection: Injection) => await execute(env, loaded, tab(injection), injection)),
    insertCSS: method(context, async (injection: Injection) => { await styleInto(env, loaded, tab(injection), injection, false) }),
    removeCSS: method(context, async (injection: Injection) => { await styleInto(env, loaded, tab(injection), injection, true) }),
    registerContentScripts: method(context, (scripts: Array<Record<string, any>>) => {
      const read = scripts.map(registeredOf)
      for (const script of read) {
        if (loaded.registered.has(script.id)) throw new Error(`Duplicate script ID '${script.id}'`)
      }
      for (const script of read) loaded.registered.set(script.id, script)
    }),
    updateContentScripts: method(context, (scripts: Array<Record<string, any>>) => {
      for (const script of scripts) {
        const before = loaded.registered.get(String(script['id']))
        if (before === undefined) throw new Error(`Content script with ID '${String(script['id'])}' does not exist or is not fully registered`)
        loaded.registered.set(before.id, registeredOf({ ...before, ...script }))
      }
    }),
    getRegisteredContentScripts: method(context, (filter?: { ids?: readonly string[] }) => listed(filter)),
    unregisterContentScripts: method(context, (filter?: { ids?: readonly string[] }) => {
      for (const each of listed(filter)) loaded.registered.delete(each.id)
    })
  }
}

function tabsOf (env: ExtensionEnv, loaded: Loaded, context: Context): Record<string, unknown> {
  // A window that was destroyed leaves its tab here; its `webContents` refuses every call.
  const all = (): Contents[] => env.contentsOf(loaded.session).filter((contents) => (contents as { isDestroyed?: () => boolean }).isDestroyed?.() !== true)
  const sender = (): Context => ({ ...context, sender: () => extensionSender(loaded) })
  // The tab's page is the one on the screen; a later window of the app runs hidden. Electron reads `active` alone:
  // `currentWindow` and `lastFocusedWindow` narrow nothing.
  const shown = (contents: Contents): Record<string, unknown> => tabOfContents(contents, contents.id === 1)
  return {
    query: method(context, (filter: Record<string, unknown> = {}) => all().filter((contents) => {
      const tab = shown(contents)
      if (typeof filter['active'] === 'boolean' && tab['active'] !== filter['active']) return false
      if (filter['url'] !== undefined) {
        const patterns = ([] as unknown[]).concat(filter['url']).map(String)
        if (!matches({ matches: patterns, excludeMatches: [] }, contents.getURL())) return false
      }
      if (typeof filter['title'] === 'string' && !new RegExp(`^${filter['title'].replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(String(tab['title']))) return false
      return filter['windowId'] === undefined || filter['windowId'] === 0 || filter['windowId'] === -2
    }).map(shown)),
    get: method(context, (tabId) => shown(contentsOfTab(env, loaded, tabId))),
    sendMessage: (...args: unknown[]) => {
      const callback = typeof args.at(-1) === 'function' ? [args.pop()] : []
      const [tabId, message, options] = args
      return method(context, async () => {
        return await sendMessage(sender(), inTab(loaded, tabId as number, (options as { frameId?: unknown } | undefined)?.frameId), message)
      })(...callback)
    },
    connect: (tabId: number, info?: { name?: unknown, frameId?: unknown }) => connect(sender(), inTab(loaded, tabId, info?.frameId), String(info?.name ?? ''), withLastError),
    reload: method(context, (tabId) => { (tabId === undefined ? all()[0] : contentsOfTab(env, loaded, tabId))?.reload() }),
    update: method(context, async (tabId, properties?: Record<string, unknown>) => {
      const [id, given] = typeof tabId === 'object' ? [undefined, tabId as Record<string, unknown>] : [tabId, properties ?? {}]
      const contents = id === undefined ? all()[0]! : contentsOfTab(env, loaded, id)
      if (typeof given['url'] === 'string') await contents.loadURL(given['url']).catch(context.report)
      if (typeof given['muted'] === 'boolean') contents.setAudioMuted?.(given['muted'])
      return tabOfContents(contents)
    }),
    getZoom: method(context, (tabId) => (tabId === undefined ? all()[0]! : contentsOfTab(env, loaded, tabId)).getZoomFactor?.() ?? 1),
    setZoom: method(context, (tabId, factor) => {
      const [id, given] = factor === undefined ? [undefined, tabId] : [tabId, factor]
      ;(id === undefined ? all()[0]! : contentsOfTab(env, loaded, id)).setZoomFactor?.(Number(given) === 0 ? 1 : Number(given))
    }),
    executeScript: method(context, async (tabId, details: Injection & { file?: string, allFrames?: unknown, frameId?: unknown }) => {
      const results = await execute(env, loaded, contentsOfTab(env, loaded, tabId), {
        ...details,
        files: details.file === undefined ? details.files ?? [] : [details.file],
        target: { allFrames: details.allFrames, ...details.frameId === undefined ? {} : { frameIds: [details.frameId] } }
      })
      return results.map((each) => each.result)
    }),
    insertCSS: method(context, async (tabId, details: Injection & { file?: string }) => {
      await styleInto(env, loaded, contentsOfTab(env, loaded, tabId), { ...details, css: details.code ?? details.css, files: details.file === undefined ? [] : [details.file] } as Injection, false)
    })
  }
}

function managementOf (loaded: () => Loaded[], own: Loaded, context: Context): Record<string, unknown> {
  const info = (each: Loaded): Record<string, unknown> => ({
    id: each.extension.id, name: each.extension.name, shortName: String(each.extension.manifest['short_name'] ?? each.extension.name),
    description: String(each.extension.manifest['description'] ?? ''), version: each.extension.version, enabled: true, mayDisable: true,
    type: 'extension', installType: 'development', offlineEnabled: false, optionsUrl: '', permissions: each.extension.manifest['permissions'] ?? [],
    hostPermissions: each.extension.manifest['host_permissions'] ?? []
  })
  return {
    getSelf: method(context, () => info(own)),
    getAll: method(context, () => loaded().map(info)),
    get: method(context, (id) => {
      const found = loaded().find((each) => each.extension.id === id)
      if (found === undefined) throw new Error(`Failed to find extension with id ${String(id)}.`)
      return info(found)
    }),
    getPermissionWarningsById: method(context, () => []),
    getPermissionWarningsByManifest: method(context, () => [])
  }
}

/** The `chrome` of `context`. `siblings` are the extensions of the same session, which `management` lists. */
export function createChrome (env: ExtensionEnv, loaded: Loaded, context: Context, siblings: () => Loaded[] = () => [loaded]): Record<string, unknown> {
  const chrome: Record<string, unknown> = {
    runtime: runtimeOf(env, loaded, context),
    storage: storageOf(loaded, context),
    i18n: i18nOf(env, loaded, context),
    dom: { openOrClosedShadowRoot: (element: { shadowRoot?: unknown }) => element.shadowRoot ?? null }
  }
  if (context.kind === 'content') return chrome
  chrome['tabs'] = tabsOf(env, loaded, context)
  if ((loaded.extension.manifest['permissions'] as unknown[] | undefined)?.includes('webRequest') === true) chrome['webRequest'] = webRequestOf(loaded, context)
  chrome['scripting'] = scriptingOf(env, loaded, context)
  chrome['management'] = managementOf(siblings, loaded, context)
  const runtime = chrome['runtime'] as Runtime & { getURL: unknown }
  chrome['extension'] = {
    getURL: runtime.getURL,
    getBackgroundPage: () => loaded.backgroundWindow ?? null,
    isAllowedFileSchemeAccess: method(context, () => loaded.allowFileAccess),
    isAllowedIncognitoAccess: method(context, () => false),
    inIncognitoContext: false,
    get lastError () { return runtime.lastError }
  }
  return chrome
}
