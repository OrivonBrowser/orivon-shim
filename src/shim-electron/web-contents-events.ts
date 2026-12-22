// The events of a `webContents` that come from the page: each source is a listener, an observer or a wrapped function
// in the page's realm, put there when the first listener of one of its events is added and taken off with the last,
// so an app that hears none of them changes nothing in its page. They follow the page to a new realm
// (`PageSeat.onMove`). Each event carries Electron's details object first and the older arguments after it.
//
// The events of a load (`did-start-navigation`, `did-navigate`, `did-fail-load`) are fired by `window-load.ts`.

import { isSent } from './input-events.js'
import { inEveryFrame, type FramePlace } from './page-frames.js'
import { OWN_FRAMES } from './web-frame-main.js'
import { APP_ADDRESS, electronEvent, type ElectronEvent, type PageSeat, type PageWindow } from './window-load.js'
import { askedByShim } from './unload-ask.js'

export interface EventTargets {
  readonly contents: {
    emit: (event: string, ...args: unknown[]) => boolean
    listenerCount: (event: string) => number
  }
  readonly seat: PageSeat
  /** `webContents.getURL()`. */
  readonly url: () => string
  /** The `mainFrame` the events name. */
  readonly frame: () => { readonly routingId: number, readonly processId: number }
  /** `true` while the page has not finished its first load: what it shows then is news. */
  readonly starting: () => boolean
  /** `true` while the shim itself moves the page's history for a load. */
  readonly quiet: () => boolean
  readonly audible: () => boolean
  readonly report: (error: unknown) => void
}

export interface ContentsEvents {
  /** Attaches what now has a listener and detaches what no longer has one. */
  sync (): void
  /** The page reached `dom-ready`: what it already shows is reported. */
  loaded (): void
  /** The page is gone. */
  stop (): void
}

/** A page's `window`, as far as the sources read it: every member may be missing. */
type Page = PageWindow & Record<string, any>

type Undo = () => void

interface Source {
  readonly events: readonly string[]
  readonly attach: (page: Page) => Undo | { readonly undo: Undo, readonly check: () => void }
}

const nothing: Undo = () => {}

/** Adds `listener` to `target` and answers what takes it off. */
function hear (target: any, type: string, listener: (event: any) => void, options?: unknown): Undo {
  if (typeof target?.addEventListener !== 'function') return nothing
  target.addEventListener(type, listener, options)
  return () => { target.removeEventListener?.(type, listener, options) }
}

const all = (...undo: Undo[]): Undo => () => { for (const each of undo) each() }

const modifiersOf = (event: any): string[] => ['shift', 'control', 'alt', 'meta']
  .filter((name) => event[name === 'control' ? 'ctrlKey' : `${name}Key`] === true)

const BUTTONS = ['left', 'middle', 'right', 'back', 'forward']

const MOUSE: Readonly<Record<string, string>> = {
  mousedown: 'mouseDown', mouseup: 'mouseUp', mousemove: 'mouseMove', mouseenter: 'mouseEnter', mouseleave: 'mouseLeave', wheel: 'mouseWheel', contextmenu: 'contextMenu'
}

const mouseOf = (event: any, place: FramePlace): Record<string, unknown> => ({
  type: MOUSE[event.type as string],
  ...place.point(event.clientX, event.clientY),
  globalX: event.screenX,
  globalY: event.screenY,
  button: event.type === 'mousemove' || event.type === 'wheel' ? undefined : BUTTONS[event.button as number],
  clickCount: event.detail,
  modifiers: modifiersOf(event),
  ...(event.type === 'wheel' ? { deltaX: -event.deltaX, deltaY: -event.deltaY } : {})
})

/** A logged value as `console-message` words it. An object with no text of its own, or whose own throws, is Electron's `[object Object]`. */
function textOf (value: unknown): string {
  try { return String(value) } catch { return '[object Object]' }
}

/** `console-message`'s level of each console method: Electron's number and name. */
const CONSOLE_LEVELS: Readonly<Record<string, readonly [number, string]>> = {
  debug: [0, 'debug'], log: [1, 'info'], info: [1, 'info'], warn: [2, 'warning'], error: [3, 'error']
}

/** The address and line of the call, two frames above the wrapper. */
function caller (): { line: number, source: string } {
  const at = /\(?((?:[a-z]+:)[^\s()]+?):(\d+):\d+\)?$/.exec(new Error().stack?.split('\n')[3] ?? '')
  return { line: Number(at?.[2] ?? 0), source: at?.[1] ?? '' }
}

const FIELD_TYPES = new Set(['text', 'password', 'search', 'email', 'url', 'telephone', 'number', 'textarea'])

/** The `params` of `context-menu`, read off the browser's own event. */
function menuParams (event: any, page: Page, url: string): Record<string, unknown> {
  const target = (event.composedPath?.()[0] ?? event.target) as any
  const link = target?.closest?.('a[href], area[href]')
  const media = target?.closest?.('img, video, audio, canvas')
  const tag = String(media?.tagName ?? '').toLowerCase()
  const field = target?.closest?.('input, textarea, [contenteditable]:not([contenteditable="false"])')
  const editable = field !== null && field !== undefined && field.readOnly !== true && field.disabled !== true
  const selection = typeof field?.selectionStart === 'number'
    ? String(field.value).slice(field.selectionStart, field.selectionEnd)
    : String(page.getSelection?.() ?? '')
  const kind = String(field?.type ?? '')
  const document = page.document as any
  const can = (command: string): boolean => { try { return document?.queryCommandEnabled?.(command) === true } catch { return false } }
  const source = String(media?.currentSrc || media?.src || '')
  return {
    x: event.clientX,
    y: event.clientY,
    linkURL: link?.href ?? '',
    linkText: link?.textContent ?? '',
    pageURL: url,
    frameURL: '',
    srcURL: source,
    mediaType: tag === 'img' ? 'image' : tag === '' ? 'none' : tag,
    hasImageContents: tag === 'img',
    isEditable: editable,
    selectionText: selection,
    titleText: target?.closest?.('[title]')?.title ?? '',
    altText: media?.alt ?? '',
    suggestedFilename: '',
    misspelledWord: '',
    dictionarySuggestions: [],
    frameCharset: document?.characterSet ?? 'UTF-8',
    spellcheckEnabled: field?.spellcheck === true,
    formControlType: kind === '' ? 'none' : kind,
    inputFieldType: kind === 'password' ? 'password' : FIELD_TYPES.has(kind) || (editable && field.isContentEditable === true) ? 'plainText' : editable ? 'other' : 'none',
    menuSourceType: event.pointerType === 'touch' ? 'touch' : event.button === -1 ? 'keyboard' : 'mouse',
    mediaFlags: {
      inError: media?.error !== undefined && media.error !== null,
      isPaused: media?.paused === true,
      isMuted: media?.muted === true,
      isLooping: media?.loop === true,
      isControlsVisible: media?.controls === true,
      canSave: source !== ''
    },
    editFlags: {
      canUndo: editable && can('undo'),
      canRedo: editable && can('redo'),
      canCut: editable && selection !== '',
      canCopy: selection !== '',
      canPaste: editable,
      canDelete: editable && selection !== '',
      canSelectAll: true,
      canEditRichly: editable && field.isContentEditable === true
    }
  }
}

export function createContentsEvents (to: EventTargets): ContentsEvents {
  const fire = (name: string, details: object, ...args: unknown[]): ElectronEvent => {
    const event = Object.assign(electronEvent(), details)
    try { to.contents.emit(name, event, ...args) } catch (error) { to.report(error) }
    return event
  }
  const ids = (): [number, number] => [to.frame().processId, to.frame().routingId]

  /** Watches the document's head, and reports what `read` answers each time it changes. */
  const head = (page: Page, read: () => string, tell: () => void): { undo: Undo, check: () => void } => {
    let last = to.starting() ? '' : read()
    const check = (): void => {
      const now = read()
      if (now === last) return
      last = now
      tell()
    }
    const Observer = page.MutationObserver as (new (run: () => void) => { observe: (node: unknown, options: object) => void, disconnect: () => void }) | undefined
    const root = page.document?.head ?? page.document?.documentElement
    // A page apart has no document here: it says so when its head changes (`isolated-page.ts`).
    if (Observer === undefined || root == null) return { undo: hear(page, 'orivon-title', check), check }
    const observer = new Observer(check)
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'content', 'rel', 'name'] })
    return { undo: () => { observer.disconnect() }, check }
  }

  const icons = (page: Page): string[] => Array.from((page.document?.querySelectorAll?.('link[rel~="icon" i]') ?? []) as ArrayLike<{ href: string }>, (link) => link.href)
  const themeColor = (page: Page): string | null => (page.document?.querySelector?.('meta[name="theme-color" i]') as { content?: string } | null | undefined)?.content ?? null

  /** The `WebFrameMain` of the frame at `place`: its frames are listed in the order of the document's elements. */
  const frameAt = (place: FramePlace): unknown => {
    let frame: any = to.frame()
    for (const element of place.frames) {
      const next = frame.frames?.[Array.from(element.ownerDocument.querySelectorAll(OWN_FRAMES)).indexOf(element)]
      if (next === undefined) break
      frame = next
    }
    return frame
  }

  const keys = (page: Page): Undo => inEveryFrame(page, (window) => {
    const listener = (event: any): void => {
      if (event.isTrusted === false && !isSent(event)) return
      const input = {
        type: event.type === 'keydown' ? 'keyDown' : 'keyUp',
        key: event.key,
        code: event.code,
        isAutoRepeat: event.repeat === true,
        isComposing: event.isComposing === true,
        shift: event.shiftKey === true,
        control: event.ctrlKey === true,
        alt: event.altKey === true,
        meta: event.metaKey === true,
        location: event.location ?? 0,
        modifiers: modifiersOf(event)
      }
      if (fire('before-input-event', {}, input).defaultPrevented) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    return all(hear(window, 'keydown', listener, true), hear(window, 'keyup', listener, true))
  })

  const mouse = (page: Page): Undo => inEveryFrame(page, (window, place) => {
    const listener = (event: any): void => {
      if (event.isTrusted === false) return
      if (fire('before-mouse-event', {}, mouseOf(event, place)).defaultPrevented) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
    return all(...['mousedown', 'mouseup', 'mousemove', 'wheel', 'contextmenu'].map((type) => hear(window, type, listener, { capture: true, passive: false })))
  })

  const input = (page: Page): Undo => inEveryFrame(page, (window, place) => {
    const listener = (event: any): void => {
      if (event.isTrusted === false) return
      const what = event.type === 'keydown'
        ? { type: 'keyDown', keyCode: event.key, modifiers: modifiersOf(event) }
        : event.type === 'keyup' ? { type: 'keyUp', keyCode: event.key, modifiers: modifiersOf(event) } : mouseOf(event, place)
      fire('input-event', {}, what)
    }
    return all(...['keydown', 'keyup', 'mousedown', 'mouseup', 'mousemove', 'mouseenter', 'mouseleave', 'wheel', 'contextmenu']
      .map((type) => hear(window, type, listener, { capture: true, passive: true })))
  })

  const navigation = (page: Page): Undo => {
    const api = page.navigation as any
    const onNavigate = (event: any): void => {
      if (to.quiet()) return
      const href = String(event.destination?.url ?? '')
      // A served page's address is the app's, not the site's (`served-page.ts`).
      const url = (page as { [APP_ADDRESS]?: (href: string) => string })[APP_ADDRESS]?.(href) ?? href
      const inPlace = event.destination?.sameDocument === true || event.hashChange === true
      const details = { url, isSameDocument: inPlace, isMainFrame: true, frame: to.frame(), initiator: to.frame() }
      fire('did-start-navigation', details, url, inPlace, true, ...ids())
      if (inPlace || event.downloadRequest != null || (event.navigationType !== 'push' && event.navigationType !== 'replace')) return
      const cancel = (asked: ElectronEvent): void => { if (asked.defaultPrevented) event.preventDefault() }
      cancel(fire('will-frame-navigate', details))
      cancel(fire('will-navigate', details, url, false, true, ...ids()))
    }
    const onEntry = (event: any): void => {
      if (to.quiet() || event.navigationType == null) return
      fire('did-navigate-in-page', {}, to.url(), true, ...ids())
    }
    return all(hear(api, 'navigate', onNavigate), hear(api, 'currententrychange', onEntry))
  }

  const contextMenu = (page: Page): Undo => inEveryFrame(page, (window, place) => hear(window, 'contextmenu', (event: any) => {
    // A menu the page drew itself is its own: Electron says nothing of a right click the page took.
    if (event.defaultPrevented || to.contents.listenerCount('context-menu') === 0) return
    event.preventDefault()
    const params = menuParams(event, window, to.url())
    fire('context-menu', {}, {
      ...params,
      ...place.point(params['x'] as number, params['y'] as number),
      ...place.frames.length === 0 ? {} : { frameURL: String(window.location?.href ?? '') },
      frame: frameAt(place)
    })
  }))

  const consoleMessages = (page: Page): Undo => {
    const console = page.console as Record<string, (...args: unknown[]) => void> | undefined
    if (console === undefined) return nothing
    let telling = false
    const undo: Undo[] = []
    for (const [method, [level, name]] of Object.entries(CONSOLE_LEVELS)) {
      const own = console[method]
      if (typeof own !== 'function') continue
      let on = true
      const wrapped = function (this: unknown, ...args: unknown[]): void {
        own.apply(this, args)
        // A listener that logs is not told of its own line.
        if (!on || telling) return
        telling = true
        try {
          const message = args.map(textOf).join(' ')
          const { line, source } = caller()
          fire('console-message', { message, level: name, lineNumber: line, sourceId: source, frame: to.frame() }, level, message, line, source)
        } finally {
          telling = false
        }
      }
      console[method] = wrapped
      undo.push(() => { on = false; if (console[method] === wrapped) console[method] = own })
    }
    return all(...undo)
  }

  const media = (page: Page): Undo => {
    let audible = to.audible()
    const changed = (): void => {
      const now = to.audible()
      if (now === audible) return
      audible = now
      fire('audio-state-changed', { audible })
    }
    const document = page.document
    return all(
      hear(document, 'playing', () => { fire('media-started-playing', {}); changed() }, true),
      hear(document, 'pause', () => { fire('media-paused', {}); changed() }, true),
      hear(document, 'ended', changed, true),
      hear(document, 'volumechange', changed, true))
  }

  const targetUrl = (page: Page): Undo => {
    let last = ''
    const show = (target: any): void => {
      const url = String(target?.closest?.('a[href], area[href]')?.href ?? '')
      if (url === last) return
      last = url
      fire('update-target-url', {}, url)
    }
    return all(
      hear(page.document, 'mouseover', (event: any) => { show(event.target) }, true),
      hear(page.document, 'focusin', (event: any) => { show(event.target) }, true),
      hear(page.document, 'focusout', () => { show(null) }, true))
  }

  const bounds = (page: Page): Undo => {
    const undo: Undo[] = []
    const now = (): { x: number, y: number, width: number, height: number } =>
      ({ x: page.screenX ?? 0, y: page.screenY ?? 0, width: page.outerWidth ?? 0, height: page.outerHeight ?? 0 })
    const changes: Readonly<Record<string, (a: number, b: number) => object>> = {
      moveTo: (x, y) => ({ ...now(), x, y }),
      moveBy: (x, y) => ({ ...now(), x: now().x + x, y: now().y + y }),
      resizeTo: (width, height) => ({ ...now(), width, height }),
      resizeBy: (width, height) => ({ ...now(), width: now().width + width, height: now().height + height })
    }
    for (const [name, asked] of Object.entries(changes)) {
      const own = page[name] as ((a: number, b: number) => void) | undefined
      if (typeof own !== 'function') continue
      const wrapped = (a: number, b: number): void => {
        if (!fire('content-bounds-updated', {}, asked(a, b)).defaultPrevented) own.call(page, a, b)
      }
      page[name] = wrapped
      undo.push(() => { if (page[name] === wrapped) page[name] = own })
    }
    return all(...undo)
  }

  const webviews = (page: Page): Undo => {
    const Observer = page.MutationObserver as (new (run: (records: any[]) => void) => { observe: (node: unknown, options: object) => void, disconnect: () => void }) | undefined
    const root = page.document?.documentElement
    if (Observer === undefined || root == null) return nothing
    const observer = new Observer((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeName !== 'WEBVIEW') continue
          const params = Object.fromEntries(Array.from(node.attributes as ArrayLike<{ name: string, value: string }>, (each) => [each.name, each.value]))
          if (fire('will-attach-webview', {}, {}, params).defaultPrevented) node.remove()
        }
      }
    })
    observer.observe(root, { subtree: true, childList: true })
    return () => { observer.disconnect() }
  }

  const SOURCES: readonly Source[] = [
    { events: ['will-navigate', 'will-frame-navigate', 'did-start-navigation', 'did-navigate-in-page'], attach: navigation },
    { events: ['page-title-updated'], attach: (page) => head(page, () => page.document?.title ?? '', () => { fire('page-title-updated', {}, page.document?.title ?? '', true) }) },
    { events: ['page-favicon-updated'], attach: (page) => head(page, () => icons(page).join(' '), () => { fire('page-favicon-updated', {}, icons(page)) }) },
    { events: ['did-change-theme-color'], attach: (page) => head(page, () => themeColor(page) ?? '', () => { fire('did-change-theme-color', {}, themeColor(page)) }) },
    { events: ['before-input-event'], attach: keys },
    { events: ['before-mouse-event'], attach: mouse },
    { events: ['input-event'], attach: input },
    { events: ['context-menu'], attach: contextMenu },
    { events: ['console-message'], attach: consoleMessages },
    { events: ['media-started-playing', 'media-paused', 'audio-state-changed'], attach: media },
    {
      events: ['enter-html-full-screen', 'leave-html-full-screen'],
      attach: (page) => hear(page.document, 'fullscreenchange', () => {
        fire(page.document?.fullscreenElement == null ? 'leave-html-full-screen' : 'enter-html-full-screen', {})
      })
    },
    { events: ['focus'], attach: (page) => hear(page, 'focus', () => { fire('focus', {}) }) },
    { events: ['blur'], attach: (page) => hear(page, 'blur', () => { fire('blur', {}) }) },
    {
      events: ['zoom-changed'],
      attach: (page) => hear(page, 'wheel', (event: any) => {
        if (event.ctrlKey === true && event.deltaY !== 0) fire('zoom-changed', {}, event.deltaY < 0 ? 'in' : 'out')
      }, { passive: true })
    },
    { events: ['update-target-url'], attach: targetUrl },
    { events: ['content-bounds-updated'], attach: bounds },
    { events: ['will-attach-webview'], attach: webviews },
    {
      events: ['will-prevent-unload'],
      attach: (page) => hear(page, 'beforeunload', (event: any) => {
        // `close()` and `app.quit()` say this one themselves (`unload-ask.ts`).
        if (askedByShim(event)) return
        if (event.defaultPrevented || (typeof event.returnValue === 'string' && event.returnValue !== '')) fire('will-prevent-unload', {})
      })
    }
  ]

  const attached = new Map<Source, { document: unknown, undo: Undo, check?: () => void }>()
  let waiting = false
  let stopped = false
  const detach = (source: Source): void => {
    attached.get(source)?.undo()
    attached.delete(source)
  }
  const sync = (): void => {
    if (stopped) return
    const page = to.seat.realm() as Page | undefined
    let wanted = false
    for (const source of SOURCES) {
      const needed = source.events.some((event) => to.contents.listenerCount(event) > 0)
      wanted ||= needed
      const held = attached.get(source)
      if (held !== undefined && (!needed || held.document !== page?.document)) detach(source)
      if (!needed || page === undefined || attached.has(source)) continue
      const made = source.attach(page)
      attached.set(source, typeof made === 'function' ? { document: page.document, undo: made } : { document: page.document, ...made })
    }
    // The page of a frame that has not joined yet is heard once it has.
    if (wanted && page === undefined && !waiting) {
      waiting = true
      // A window closed before its page loaded rejects, and there is nothing to hear.
      void to.seat.whenHost().then(() => { waiting = false; sync() }, () => {})
    }
  }

  return {
    sync,
    loaded: () => {
      sync()
      for (const { check } of attached.values()) check?.()
    },
    stop: () => {
      stopped = true
      for (const source of [...attached.keys()]) detach(source)
    }
  }
}
