// `webContents.sendInputEvent`, as far as a page can make input of its own: each event is dispatched on the page with
// what Electron's would carry, and what the browser does on real input (typing, deleting, moving the focus, clicking,
// scrolling) is done by hand. The events are untrusted, so a call that needs a person's gesture is still refused, and
// `:hover` does not follow the mouse. The facts case `exports-page.cjs` records what Electron does.

export interface InputEvent {
  type: string
  keyCode?: unknown
  modifiers?: unknown
  x?: unknown
  y?: unknown
  button?: unknown
  clickCount?: unknown
  deltaX?: unknown
  deltaY?: unknown
  movementX?: unknown
  movementY?: unknown
}

/** The events made here. A listener that hears only the person's own input hears these too, as Electron's hears what `sendInputEvent` sends. */
const SENT = new WeakSet<Event>()

/** Whether `sendInputEvent` made `event`. */
export const isSent = (event: Event): boolean => SENT.has(event)

/** A page's realm, whose event classes make the events. */
export interface InputRealm {
  readonly document?: Document | undefined
  readonly KeyboardEvent?: typeof KeyboardEvent | undefined
  readonly MouseEvent?: typeof MouseEvent | undefined
  readonly WheelEvent?: typeof WheelEvent | undefined
  readonly PointerEvent?: typeof PointerEvent | undefined
  readonly scrollBy?: ((x: number, y: number) => void) | undefined
}

const NAMED: Readonly<Record<string, string>> = {
  return: 'Enter', enter: 'Enter', escape: 'Escape', esc: 'Escape', space: ' ', plus: '+', tab: 'Tab', backspace: 'Backspace', delete: 'Delete',
  insert: 'Insert', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', home: 'Home', end: 'End', pageup: 'PageUp',
  pagedown: 'PageDown', capslock: 'CapsLock', numlock: 'NumLock'
}
const SHIFTED: Readonly<Record<string, string>> = { '+': 'Equal', '=': 'Equal', '-': 'Minus', ',': 'Comma', '.': 'Period', '/': 'Slash', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', '`': 'Backquote', ' ': 'Space' }
const BUTTONS: Readonly<Record<string, number>> = { left: 0, middle: 1, right: 2 }
const FOCUSABLE = 'a[href], area[href], button, input, select, textarea, iframe, [tabindex], [contenteditable]:not([contenteditable="false"])'

function keyOf (keyCode: string): { key: string, code: string } {
  const named = NAMED[keyCode.toLowerCase()]
  const key = named ?? (/^f\d\d?$/i.test(keyCode) ? keyCode.toUpperCase() : keyCode)
  let code = key
  if (/^[a-z]$/i.test(key)) code = `Key${key.toUpperCase()}`
  else if (/^\d$/.test(key)) code = `Digit${key}`
  else if (key.length === 1) code = SHIFTED[key] ?? ''
  return { key, code }
}

function modifiersOf (modifiers: unknown): { shiftKey: boolean, ctrlKey: boolean, altKey: boolean, metaKey: boolean } {
  const given = new Set(Array.isArray(modifiers) ? modifiers.map((each) => String(each).toLowerCase()) : [])
  return {
    shiftKey: given.has('shift'),
    ctrlKey: given.has('control') || given.has('ctrl'),
    altKey: given.has('alt'),
    metaKey: given.has('meta') || given.has('cmd') || given.has('command') || given.has('super')
  }
}

const isEditable = (element: Element): boolean => element.tagName === 'TEXTAREA' || (element as HTMLElement).isContentEditable === true ||
  (element.tagName === 'INPUT' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes((element as HTMLInputElement).type))

/** Types `text` over the selection, with the `beforeinput` and `input` the browser makes where it can. */
export function insertInto (document: Document, text: string): void {
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, text)) return
  const field = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
  if (field === null || typeof field.value !== 'string') return
  const start = field.selectionStart ?? field.value.length
  const end = field.selectionEnd ?? start
  field.value = field.value.slice(0, start) + text + field.value.slice(end)
  field.setSelectionRange?.(start + text.length, start + text.length)
  field.dispatchEvent(new (document.defaultView as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
}

export interface InputSender { send (event: InputEvent): void }

/** On a page with no document here: sends the event to the page's own sender (`isolated-page.ts`). */
export const PAGE_INPUT: unique symbol = Symbol('orivon.electron.pageInput')

/** Refuses what Electron cannot convert to an event. */
export function checkInput (event: InputEvent): void {
  if (event === null || typeof event !== 'object' || typeof event.type !== 'string') throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(event))
}

export function createInputSender (realm: () => InputRealm | undefined): InputSender {
  let pressed: { target: Element, button: number } | undefined

  const moveFocus = (document: Document, back: boolean): void => {
    const stops = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE))
      .filter((element) => !element.hasAttribute('disabled') && element.getAttribute('tabindex') !== '-1')
    if (stops.length === 0) return
    const at = stops.indexOf(document.activeElement as HTMLElement)
    stops[(at + (back ? (at <= 0 ? stops.length - 1 : -1) : 1) + stops.length) % stops.length]?.focus()
  }

  const enter = (document: Document, target: Element): void => {
    const tag = target.tagName
    if (tag === 'BUTTON' || tag === 'A' || (tag === 'INPUT' && ['button', 'submit', 'reset', 'image'].includes((target as HTMLInputElement).type))) (target as HTMLElement).click()
    else if (tag === 'TEXTAREA' || (target as HTMLElement).isContentEditable === true) insertInto(document, '\n')
    else if (tag === 'INPUT') (target as HTMLInputElement).form?.requestSubmit()
  }

  const keyboard = (page: InputRealm, document: Document, event: InputEvent): void => {
    const type = event.type === 'keyUp' ? 'keyup' : event.type === 'char' ? 'keypress' : 'keydown'
    const { key, code } = keyOf(String(event.keyCode ?? ''))
    const modifiers = modifiersOf(event.modifiers)
    const Keyboard = page.KeyboardEvent ?? (globalThis as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent
    if (Keyboard === undefined) return
    const target = document.activeElement ?? document.body
    const fired = new Keyboard(type, { key, code, ...modifiers, bubbles: true, cancelable: true, composed: true })
    SENT.add(fired)
    if (!target.dispatchEvent(fired)) return
    const plain = !modifiers.ctrlKey && !modifiers.metaKey && !modifiers.altKey
    if (event.type === 'char') {
      if (key === 'Enter') enter(document, target)
      else if (plain && isEditable(target) && key.length === 1) insertInto(document, key)
      else if (key === ' ' && (target.tagName === 'BUTTON' || (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'checkbox'))) (target as HTMLElement).click()
    } else if (type === 'keydown') {
      if (key === 'Tab') moveFocus(document, modifiers.shiftKey)
      else if (key === 'Backspace' && isEditable(target)) document.execCommand?.('delete')
      else if (key === 'Delete' && isEditable(target)) document.execCommand?.('forwardDelete')
    }
  }

  const mouse = (page: InputRealm, document: Document, event: InputEvent): void => {
    const x = Number(event.x) || 0
    const y = Number(event.y) || 0
    const target = document.elementFromPoint?.(x, y) ?? document.body
    const button = BUTTONS[String(event.button ?? 'left')] ?? 0
    const detail = Number(event.clickCount) || 1
    const Mouse = page.MouseEvent ?? (globalThis as { MouseEvent?: typeof MouseEvent }).MouseEvent
    if (Mouse === undefined) return
    const Pointer = page.PointerEvent ?? Mouse
    const init = {
      clientX: x, clientY: y, button, detail, ...modifiersOf(event.modifiers), bubbles: true, cancelable: true, composed: true,
      movementX: Number(event.movementX) || 0, movementY: Number(event.movementY) || 0
    }
    const fire = (Class: typeof MouseEvent, type: string, more: object = {}): boolean => target.dispatchEvent(new Class(type, { ...init, ...more }))
    switch (event.type) {
      case 'mouseDown': {
        pressed = { target, button }
        fire(Pointer as typeof MouseEvent, 'pointerdown')
        if (fire(Mouse, 'mousedown')) (target.closest?.(FOCUSABLE) as HTMLElement | null)?.focus()
        if (button === 2) fire(Mouse, 'contextmenu', { detail: 0 })
        return
      }
      case 'mouseUp': {
        fire(Pointer as typeof MouseEvent, 'pointerup')
        fire(Mouse, 'mouseup')
        const same = pressed?.target === target && pressed.button === button
        pressed = undefined
        if (!same) return
        if (button !== 0) { fire(Mouse, 'auxclick'); return }
        // A click event of a script's runs what the element does on a click: a link is followed, a box ticked.
        fire(Mouse, 'click')
        if (detail === 2) fire(Mouse, 'dblclick')
        return
      }
      case 'mouseMove': {
        fire(Pointer as typeof MouseEvent, 'pointermove')
        fire(Mouse, 'mousemove')
        return
      }
      case 'mouseEnter': fire(Mouse, 'mouseover'); return
      case 'mouseLeave': fire(Mouse, 'mouseout'); return
      case 'contextMenu': fire(Mouse, 'contextmenu', { button: 2 }); return
      case 'mouseWheel': {
        const Wheel = page.WheelEvent ?? (globalThis as { WheelEvent?: typeof WheelEvent }).WheelEvent
        // Electron's deltas are the way the wheel turns, the page's the way it scrolls.
        const deltaX = -(Number(event.deltaX) || 0)
        const deltaY = -(Number(event.deltaY) || 0)
        if (Wheel !== undefined && !target.dispatchEvent(new Wheel('wheel', { ...init, button: 0, detail: 0, deltaX, deltaY }))) return
        let scroller: Element | null = target
        while (scroller !== null && scroller !== document.body && scroller !== document.documentElement && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement
        if (scroller === null || scroller === document.body || scroller === document.documentElement) page.scrollBy?.(deltaX, deltaY)
        else scroller.scrollBy?.(deltaX, deltaY)
      }
    }
  }

  return {
    send (event) {
      checkInput(event)
      const page = realm()
      const document = page?.document
      if (page === undefined || document?.body == null) return
      if (['keyDown', 'rawKeyDown', 'keyUp', 'char'].includes(event.type)) keyboard(page, document, event)
      else mouse(page, document, event)
    }
  }
}
