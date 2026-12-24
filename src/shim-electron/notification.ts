// `Notification` of the main process: the browser's own where the person allows the site to notify, else a card drawn
// by the shim in the page layer, seen only while the tab is in sight; never both for one notification. The first `show()`
// asks and waits for nothing: until the person allows it, each one is a card to its end. The permission reads `denied`
// for a site the person has not decided about too, so anything but `granted` asks, and a blocked site is answered at
// once with no question. A card keeps what only a card can do:
// `actions` and `hasReply`. What both do follows the facts case `notification.cjs` of Electron on Linux: `show` follows
// each `show()`, replacing what it showed before; a click answers `click`, an action `action`, one closed by the person
// or left to run out `close`, and `close()` says nothing. `reply` is Electron's on macOS and Windows; a card with
// `hasReply` has the field all the same, since an app that asked for one waits for the answer.
//
// A card does not reach a person who is away. Where the site may notify and the page is out of sight, what only a card
// can do has the browser's own beside it, the same notification: one `show`, and whichever is answered or closed first
// takes the other.

import { EventEmitter } from './emitter.js'
import { createPageLayer, type Layer, type LayerRealm, type LayerTheme } from './page-layer.js'

export interface NotificationAction { type?: unknown, text?: unknown }

export interface NotificationOptions {
  readonly title?: unknown
  readonly subtitle?: unknown
  readonly body?: unknown
  readonly silent?: unknown
  readonly icon?: unknown
  readonly hasReply?: unknown
  readonly replyPlaceholder?: unknown
  readonly timeoutType?: unknown
  readonly urgency?: unknown
  readonly actions?: unknown
  readonly closeButtonText?: unknown
  readonly sound?: unknown
  readonly toastXml?: unknown
  readonly groupId?: unknown
  readonly groupTitle?: unknown
  readonly id?: unknown
}

/** The browser's `Notification`, as much of it as is used. */
export interface WebNotification {
  onshow: (() => void) | null
  onclick: (() => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  close: () => void
}

export interface WebNotificationClass {
  new (title: string, options: { body: string, silent: boolean, tag: string, icon?: string, requireInteraction: boolean }): WebNotification
  readonly permission: string
  requestPermission: () => unknown
}

export type NotificationRealm = LayerRealm & {
  readonly Notification?: unknown
  readonly focus?: () => void
  readonly addEventListener?: (type: string, listener: () => void) => void
  readonly removeEventListener?: (type: string, listener: () => void) => void
}

export interface NotificationDeps {
  /** The tab's realm, where the cards are drawn and the browser's notifications are made. */
  readonly realm: NotificationRealm
  /** `electron.nativeTheme`, read when a card is drawn. */
  readonly theme: () => LayerTheme
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
}

/** How long a card with no `timeoutType` of `never` stays where nobody touches it. */
export const CARD_MS = 10_000

const CSS = `
.notifications { position: fixed; top: 12px; right: 12px; display: flex; flex-direction: column; gap: 8px; width: min(340px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto; }
.card { display: grid; grid-template-columns: auto 1fr auto; gap: 4px 10px; padding: 12px; background: Canvas; color: CanvasText; border: 1px solid GrayText; border-radius: 8px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25); cursor: pointer; }
.card img { grid-row: span 3; width: 40px; height: 40px; object-fit: contain; }
.card h2 { grid-column: 2; margin: 0; font-size: 14px; overflow-wrap: anywhere; }
.card p { grid-column: 2; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.card .dismiss { grid-column: 3; grid-row: 1; align-self: start; border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 16px; }
.card .row { grid-column: 1 / -1; display: flex; gap: 6px; flex-wrap: wrap; }
.card input { flex: 1; min-width: 0; font: inherit; }
`

const text = (value: unknown): string => typeof value === 'string' ? value : ''

/** The address an `icon` is drawn from: a `NativeImage` answers one, a string is used where the page can load it. */
function iconAddress (icon: unknown): string | undefined {
  const url = (icon as { toDataURL?: () => unknown } | null)?.toDataURL
  if (typeof url === 'function') {
    const made = url.call(icon)
    return typeof made === 'string' && made.length > 'data:image/png;base64,'.length ? made : undefined
  }
  return typeof icon === 'string' && /^(data:|https?:|blob:|\/)/.test(icon) ? icon : undefined
}

export interface NotificationLike extends EventEmitter {
  readonly id: string
  title: string
  show (): void
  close (): void
}

export function createNotification (deps: NotificationDeps) {
  let layer: Layer | undefined
  let stack: HTMLElement | undefined

  const container = (): HTMLElement | undefined => {
    const document = deps.realm.document
    if (document === undefined) return undefined
    if (stack === undefined || !stack.isConnected) {
      layer?.close()
      stack = document.createElement('div')
      stack.className = 'notifications'
      layer = createPageLayer(deps.realm, deps.theme()).open(stack, { modal: false, css: CSS })
    }
    return stack
  }

  const emitLater = (note: EventEmitter, name: string, details: object, ...rest: unknown[]): void => {
    deps.task(() => {
      try { note.emit(name, { preventDefault: () => {}, defaultPrevented: false, ...details }, ...rest) } catch (error) { deps.report(error) }
    })
  }

  /** The browser's class, or `undefined` where the page has none it can ask with. */
  const web = (): WebNotificationClass | undefined => {
    const found = deps.realm.Notification as WebNotificationClass | undefined
    return typeof found === 'function' && typeof found.requestPermission === 'function' ? found : undefined
  }
  /** The one question of the page: a person who dismissed it is not asked again. */
  let asked = false
  const ask = (found: WebNotificationClass): void => {
    if (asked) return
    asked = true
    void (async () => await found.requestPermission())().catch(deps.report)
  }

  return class Notification extends EventEmitter implements NotificationLike {
    static isSupported (): boolean { return true }
    static async getHistory (): Promise<unknown[]> { return [] }
    static remove (_id?: unknown): void {}
    static removeAll (): void {}
    static removeGroup (_group?: unknown): void {}
    /** macOS and Windows only. */
    static handleActivation: undefined = undefined

    readonly id: string
    readonly groupId: string
    readonly groupTitle: string
    title: string
    subtitle: string
    body: string
    silent: boolean
    icon: unknown
    hasReply: boolean
    replyPlaceholder: string
    timeoutType: string
    urgency: string
    actions: NotificationAction[]
    closeButtonText: string
    sound: string
    toastXml: string
    #card: HTMLElement | undefined
    #timer: ReturnType<typeof setTimeout> | undefined
    #native: WebNotification | undefined
    /** Waits for the person's return, when a card's time starts to run. */
    #returned: (() => void) | undefined

    constructor (options: NotificationOptions | null = {}) {
      super()
      const given = options ?? {}
      this.id = text(given.id) === '' ? crypto.randomUUID() : text(given.id)
      this.groupId = text(given.groupId)
      this.groupTitle = text(given.groupTitle)
      this.title = text(given.title)
      this.subtitle = text(given.subtitle)
      this.body = text(given.body)
      this.silent = given.silent === true
      this.icon = given.icon
      this.hasReply = given.hasReply === true
      this.replyPlaceholder = text(given.replyPlaceholder)
      this.timeoutType = text(given.timeoutType)
      this.urgency = text(given.urgency)
      this.actions = Array.isArray(given.actions) ? [...given.actions as NotificationAction[]] : []
      this.closeButtonText = text(given.closeButtonText)
      this.sound = text(given.sound)
      this.toastXml = text(given.toastXml)
    }

    show (): void {
      this.#remove()
      const found = web()
      const allowed = found?.permission === 'granted'
      if (found !== undefined && allowed && !this.#needsCard()) { this.#showNative(found); return }
      const away = allowed && this.#outOfSight()
      this.#drawCard(away)
      if (found !== undefined && away) this.#showNative(found, true)
      if (found !== undefined && !allowed) ask(found)
    }

    #outOfSight (): boolean {
      const document = deps.realm.document as { visibilityState?: string, hasFocus?: () => boolean } | undefined
      return document?.visibilityState === 'hidden' || document?.hasFocus?.() === false
    }

    #needsCard (): boolean {
      return this.hasReply || this.actions.some((action) => action?.type === undefined || action.type === 'button')
    }

    /** `beside` a card: the card says `show`, and the browser's own waits for the person as the card does. */
    #showNative (found: WebNotificationClass, beside = false): void {
      const address = iconAddress(this.icon)
      let native: WebNotification
      try {
        native = new found(this.title, {
          body: this.body,
          silent: this.silent,
          tag: this.id,
          ...(address === undefined ? {} : { icon: address }),
          requireInteraction: beside || this.timeoutType === 'never'
        })
      } catch {
        if (!beside) this.#drawCard()
        return
      }
      this.#native = native
      native.onshow = () => { if (!beside) emitLater(this, 'show', {}) }
      native.onclick = () => {
        // The browser brings the tab forward for this call only inside the handler.
        deps.realm.focus?.()
        this.#remove()
        emitLater(this, 'click', {})
      }
      native.onclose = () => {
        if (this.#native !== native) return
        this.#native = undefined
        this.#dismiss()
      }
      native.onerror = () => {
        if (!beside) emitLater(this, 'failed', {}, 'The browser could not show the notification.')
        else if (this.#native === native) this.#native = undefined
      }
    }

    /** `away`: nobody is there to see it, so its time starts when the person returns. */
    #drawCard (away = false): void {
      const into = container()
      if (into === undefined) return
      const document = into.ownerDocument
      const make = <K extends keyof HTMLElementTagNameMap>(tag: K, content = '', className = ''): HTMLElementTagNameMap[K] => {
        const element = document.createElement(tag)
        if (content !== '') element.textContent = content
        if (className !== '') element.className = className
        return element
      }
      const card = make('div', '', 'card')
      card.setAttribute('role', this.urgency === 'critical' ? 'alert' : 'status')
      const address = iconAddress(this.icon)
      if (address !== undefined) card.appendChild(Object.assign(make('img'), { src: address, alt: '' }))
      card.appendChild(make('h2', this.title))
      const dismiss = make('button', '\u00d7', 'dismiss')
      dismiss.setAttribute('aria-label', this.closeButtonText === '' ? 'Close' : this.closeButtonText)
      dismiss.addEventListener('click', (event) => {
        event.stopPropagation()
        this.#dismiss()
      })
      card.appendChild(dismiss)
      for (const line of [this.subtitle, this.body]) if (line !== '') card.appendChild(make('p', line))

      const actions = this.actions.filter((action) => action?.type === undefined || action.type === 'button')
      if (actions.length > 0 || this.hasReply) {
        const row = make('div', '', 'row')
        actions.forEach((action) => {
          const index = this.actions.indexOf(action)
          const button = make('button', text(action.text))
          button.addEventListener('click', (event) => {
            event.stopPropagation()
            this.#remove()
            emitLater(this, 'action', { actionIndex: index, selectionIndex: -1 }, index, -1)
          })
          row.appendChild(button)
        })
        if (this.hasReply) {
          const input = Object.assign(make('input'), { placeholder: this.replyPlaceholder })
          input.setAttribute('aria-label', 'Reply')
          const send = make('button', 'Reply')
          const reply = (): void => {
            const answer = input.value
            this.#remove()
            emitLater(this, 'reply', { reply: answer }, answer)
          }
          input.addEventListener('click', (event) => { event.stopPropagation() })
          input.addEventListener('keydown', (event) => { if (event.key === 'Enter') reply() })
          send.addEventListener('click', (event) => {
            event.stopPropagation()
            reply()
          })
          row.append(input, send)
        }
        card.appendChild(row)
      }

      card.addEventListener('click', () => {
        this.#remove()
        emitLater(this, 'click', {})
      })
      // A card somebody is reading does not run out.
      card.addEventListener('mouseenter', () => { this.#stopTimer() })
      card.addEventListener('mouseleave', () => { this.#startTimer() })
      card.addEventListener('focusin', () => { this.#stopTimer() })

      into.appendChild(card)
      this.#card = card
      if (away) this.#awaitReturn()
      else this.#startTimer()
      emitLater(this, 'show', {})
    }

    /** Takes the notification away. Electron on Linux says nothing of one the app closed. */
    close (): void { this.#remove() }

    #awaitReturn (): void {
      this.#returned = () => {
        if (this.#outOfSight()) return
        this.#stopWaiting()
        this.#startTimer()
      }
      deps.realm.addEventListener?.('focus', this.#returned)
    }

    #stopWaiting (): void {
      if (this.#returned !== undefined) deps.realm.removeEventListener?.('focus', this.#returned)
      this.#returned = undefined
    }

    #dismiss (): void {
      this.#remove()
      emitLater(this, 'close', {})
    }

    #startTimer (): void {
      this.#stopTimer()
      if (this.timeoutType !== 'never') this.#timer = setTimeout(() => { this.#dismiss() }, CARD_MS)
    }

    #stopTimer (): void {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }

    #remove (): void {
      const native = this.#native
      this.#native = undefined
      if (native !== undefined) {
        native.onshow = null
        native.onclick = null
        native.onclose = null
        native.onerror = null
        native.close()
      }
      this.#stopTimer()
      this.#stopWaiting()
      this.#card?.remove()
      this.#card = undefined
      if (stack !== undefined && stack.childElementCount === 0) {
        layer?.close()
        layer = undefined
        stack = undefined
      }
    }
  }
}
