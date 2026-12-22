// `dialog`'s message boxes. `showMessageBox` is a modal the shim draws in the page layer; `showMessageBoxSync` has to
// answer before it returns, so it is made of the browser's own `alert`, `confirm` and `prompt`, which stop the page.
// The options and what a cancel answers are Electron's (tests/facts/message-box.cjs). README.md's Design notes,
// "message boxes", has what each browser box becomes.

import { createPageLayer, type LayerRealm, type LayerTheme } from './page-layer.js'

export interface MessageBoxReturnValue {
  readonly response: number
  readonly checkboxChecked: boolean
}

/** The parts of a window a box is made of. */
export interface DialogWindow extends LayerRealm {
  alert?: ((message: string) => void) | undefined
  confirm?: ((message: string) => boolean) | undefined
  prompt?: ((message: string, value?: string) => string | null) | undefined
}

interface Button {
  readonly label: string
  /** The letter that presses it with Alt, lower case. */
  readonly key: string | undefined
}

export interface MessageBox {
  readonly type: 'none' | 'info' | 'error' | 'question' | 'warning'
  readonly title: string
  readonly message: string
  readonly detail: string
  readonly buttons: readonly Button[]
  readonly defaultId: number
  readonly cancelId: number
  readonly checkboxLabel: string
  readonly checkboxChecked: boolean
  readonly icon: string | undefined
  readonly signal: AbortSignal | undefined
}

const ICONS: Readonly<Record<string, string>> = { info: 'ℹ', error: '✖', question: '?', warning: '⚠' }

function text (options: Record<string, unknown>, name: string): string {
  const value = options[name]
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  // Electron's own words, which capitalise every name but the checkbox's.
  const shown = name === 'checkboxLabel' ? name : `${name.slice(0, 1).toUpperCase()}${name.slice(1)}`
  throw new TypeError(`${shown} must be a string`)
}

/** `&x` marks the access key of a label and `&&` is one `&`. */
function accessKey (label: string): Button {
  let key: string | undefined
  const shown = label.replace(/&(.?)/g, (_match, after: string) => {
    if (after !== '&' && after !== '') key ??= after.toLowerCase()
    return after
  })
  return { label: shown, key }
}

function iconUrl (icon: unknown): string | undefined {
  if (typeof icon === 'string') return icon === '' ? undefined : icon
  const image = icon as { toDataURL?: () => string, isEmpty?: () => boolean } | null | undefined
  return typeof image?.toDataURL === 'function' && image.isEmpty?.() !== true ? image.toDataURL() : undefined
}

/** The options as Electron reads them: what it throws for, and the button a cancel answers. */
export function readMessageBox (value: unknown): MessageBox {
  const options = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const buttons = options['buttons'] ?? []
  if (!Array.isArray(buttons)) throw new TypeError('Buttons must be an array')
  const title = text(options, 'title')
  const message = text(options, 'message')
  const detail = text(options, 'detail')
  const checkboxLabel = text(options, 'checkboxLabel')
  const checkboxChecked = options['checkboxChecked'] === true
  if (checkboxChecked && checkboxLabel === '') throw new Error('checkboxChecked requires that checkboxLabel also be passed')
  const defaultId = typeof options['defaultId'] === 'number' ? options['defaultId'] : -1
  const labels = buttons.map(String)
  let cancelId = options['cancelId'] as number | undefined
  if (typeof cancelId !== 'number') {
    const named = labels.findIndex((label) => ['cancel', 'no'].includes(label.toLowerCase()))
    cancelId = named !== -1 ? named : (defaultId === 0 && labels.length > 1 ? 1 : 0)
  }
  const normalize = options['normalizeAccessKeys'] === true
  const type = options['type']
  return {
    type: type === 'info' || type === 'error' || type === 'question' || type === 'warning' ? type : 'none',
    title,
    message,
    detail,
    buttons: (labels.length === 0 ? ['OK'] : labels).map((label) => normalize ? accessKey(label) : { label, key: undefined }),
    defaultId,
    cancelId,
    checkboxLabel,
    checkboxChecked,
    icon: iconUrl(options['icon']),
    signal: options['signal'] as AbortSignal | undefined
  }
}

const CSS = `
.box { display: flex; gap: 16px; padding: 20px; min-width: min(360px, calc(100vw - 80px)); max-width: 520px; }
.box .icon { flex: none; width: 32px; font-size: 28px; line-height: 32px; text-align: center; }
.box img.icon { height: 32px; object-fit: contain; }
.box .body { flex: 1; min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.box .title { margin: 0 0 8px; font-size: 12px; opacity: 0.7; }
.box .message { margin: 0 0 8px; font-weight: 600; }
.box .detail { margin: 0 0 8px; }
.box label { display: flex; gap: 8px; align-items: center; margin: 12px 0 0; }
.box .buttons { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 20px; white-space: normal; }
.box button { font: inherit; padding: 6px 16px; }
`

/** Draws `box` over the page and answers once a button, Escape or its `signal` has. */
function draw (window: DialogWindow, theme: LayerTheme, box: MessageBox): Promise<MessageBoxReturnValue> {
  const document = window.document as Document
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, content?: string): HTMLElementTagNameMap[K] => {
    const element = document.createElement(tag)
    element.className = className
    if (content !== undefined) element.textContent = content
    return element
  }
  return new Promise((resolve) => {
    let done = false
    let putBack = false
    let checked = box.checkboxChecked
    let close = (): void => {}
    const answer = (response: number): void => {
      if (done) return
      done = true
      box.signal?.removeEventListener('abort', cancel)
      close()
      resolve({ response, checkboxChecked: box.checkboxLabel !== '' && checked })
    }
    const cancel = (): void => { answer(box.cancelId) }
    // Drawn anew when the page took it: `document.open` takes the listeners of what it removes.
    const restore = (): void => {
      if (done) return
      if (putBack) { cancel(); return }
      putBack = true
      try { mount() } catch { cancel() }
    }
    const mount = (): void => {
      const content = make('div', 'box')
      content.setAttribute('role', 'alertdialog')
      if (box.icon !== undefined) {
        const image = make('img', 'icon')
        image.alt = ''
        image.src = box.icon
        content.appendChild(image)
      } else if (ICONS[box.type] !== undefined) {
        content.appendChild(make('div', 'icon', ICONS[box.type]))
      }
      const body = make('div', 'body')
      content.appendChild(body)
      if (box.title !== '') body.appendChild(make('p', 'title', box.title))
      body.appendChild(make('p', 'message', box.message))
      if (box.detail !== '') body.appendChild(make('p', 'detail', box.detail))
      const checkbox = make('input', 'check')
      checkbox.type = 'checkbox'
      checkbox.checked = checked
      checkbox.addEventListener('change', () => { checked = checkbox.checked })
      if (box.checkboxLabel !== '') {
        const label = make('label', 'checkbox')
        label.append(checkbox, document.createTextNode(box.checkboxLabel))
        body.appendChild(label)
      }
      const row = make('div', 'buttons')
      body.appendChild(row)

      const elements = box.buttons.map((button, index) => {
        const element = make('button', 'button', button.label)
        element.type = 'button'
        element.addEventListener('click', () => {
          checked = checkbox.checked
          answer(index)
        })
        row.appendChild(element)
        return element
      })
      ;(elements[box.defaultId] ?? elements[0])?.setAttribute('autofocus', '')
      content.addEventListener('keydown', (event) => {
        if (!event.altKey || event.repeat) return
        const index = box.buttons.findIndex((button) => button.key === event.key.toLowerCase())
        if (index === -1) return
        event.preventDefault()
        checked = checkbox.checked
        answer(index)
      })
      const layer = createPageLayer(window, theme).open(content, { modal: true, css: CSS, onDismiss: cancel, onLost: restore })
      layer.root.setAttribute('aria-label', box.title !== '' ? box.title : box.message)
      close = layer.close
    }
    mount()
    box.signal?.addEventListener('abort', cancel)
  })
}

/**
 * Shows boxes one after another for each `parent`: one asked for while another of the same parent is up waits.
 * A box whose `signal` has aborted is never shown. `window` answers where the boxes of a parent are drawn: over the
 * page of a painted window, which alone is then held, or over the tab. One drawn in a page that goes is cancelled.
 */
export function createMessageBoxes (window: (parent: unknown) => DialogWindow | undefined, theme: LayerTheme): (parent: unknown, box: MessageBox) => Promise<MessageBoxReturnValue> {
  const last = new Map<unknown, Promise<unknown>>()
  return async (parent, box) => {
    const cancelled: MessageBoxReturnValue = { response: box.cancelId, checkboxChecked: box.checkboxChecked }
    if (box.signal?.aborted === true) return cancelled
    const show = async (): Promise<MessageBoxReturnValue> => {
      const realm = window(parent)
      if (box.signal?.aborted === true || realm === undefined) return cancelled
      const drawn = draw(realm, theme, box)
      if (realm === window(null)) return await drawn
      const page = realm as Partial<Pick<Window, 'addEventListener' | 'removeEventListener'>>
      let gone = (): void => {}
      const left = new Promise<MessageBoxReturnValue>((resolve) => { gone = () => { resolve(cancelled) } })
      const owner = parent as { once?: (event: string, listener: () => void) => void, removeListener?: (event: string, listener: () => void) => void }
      owner.once?.('closed', gone)
      page.addEventListener?.('pagehide', gone)
      try { return await Promise.race([drawn, left]) } finally {
        owner.removeListener?.('closed', gone)
        try { page.removeEventListener?.('pagehide', gone) } catch { /* its frame is gone */ }
      }
    }
    const before = last.get(parent)
    // A box that waits keeps its place in the line, so an abort answers its caller and nothing else moves.
    let stop = (): void => {}
    const aborted = before === undefined || box.signal === undefined
      ? undefined
      : new Promise<MessageBoxReturnValue>((resolve) => {
        const answer = (): void => { resolve(cancelled) }
        box.signal?.addEventListener('abort', answer)
        stop = () => { box.signal?.removeEventListener('abort', answer) }
      })
    const shown = before === undefined ? show() : before.then(show, show)
    last.set(parent, shown)
    const forget = (): void => { if (last.get(parent) === shown) last.delete(parent) }
    shown.then(forget, forget)
    if (aborted === undefined) return await shown
    try {
      return await Promise.race([shown, aborted])
    } finally {
      stop()
    }
  }
}

const words = (box: MessageBox): string => [box.title, box.message, box.detail].filter((part) => part !== '').join('\n\n')

/**
 * The browser's own boxes, which stop the page until they are answered. A browser that stops a page's boxes answers
 * each at once with its refusal, so Cancel is always the button a cancel answers.
 */
export function showBrowserBox (window: DialogWindow, box: MessageBox): number {
  const { alert, confirm, prompt } = window
  if (alert === undefined || confirm === undefined || prompt === undefined) throw new Error('this realm has no alert, confirm and prompt')
  const { buttons } = box
  const cancel = box.cancelId >= 0 && box.cancelId < buttons.length ? box.cancelId : 0
  if (buttons.length === 1) {
    alert.call(window, words(box))
    return 0
  }
  if (buttons.length === 2) {
    const other = 1 - cancel
    const asked = `${words(box)}\n\nOK: ${buttons[other]?.label ?? ''}. Cancel: ${buttons[cancel]?.label ?? ''}.`
    return confirm.call(window, asked) ? other : cancel
  }
  const asked = `${words(box)}\n\n${buttons.map((button, index) => `${index + 1}. ${button.label}`).join('\n')}`
  const suggested = box.defaultId >= 0 && box.defaultId < buttons.length ? String(box.defaultId + 1) : ''
  for (;;) {
    const answer = prompt.call(window, asked, suggested)
    if (answer === null) return box.cancelId
    const index = Number(answer.trim()) - 1
    if (Number.isInteger(index) && index >= 0 && index < buttons.length) return index
  }
}
