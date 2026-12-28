import { Window } from 'happy-dom'
import { describe, expect, it } from 'vitest'
import { EventEmitter } from '../emitter.js'
import { createPageLayer, type LayerRealm, type LayerTheme } from '../page-layer.js'

function page (): { realm: LayerRealm, document: Document, theme: EventEmitter & { shouldUseDarkColors: boolean }, hosts: () => Element[] } {
  const window = new Window({ url: 'http://site.test/' })
  const document = window.document as unknown as Document
  const theme = Object.assign(new EventEmitter(), { shouldUseDarkColors: false })
  const before = document.documentElement.children.length
  return { realm: window as unknown as LayerRealm, document, theme, hosts: () => Array.from(document.documentElement.children).slice(before) }
}

function button (document: Document, label: string): HTMLButtonElement {
  const element = document.createElement('button')
  element.textContent = label
  return element
}

const key = (target: Element, name: string, shiftKey = false): boolean => {
  const Event = (target.ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent
  return target.dispatchEvent(new Event('keydown', { key: name, shiftKey, bubbles: true, composed: true, cancelable: true }))
}

describe('the page layer', () => {
  it('draws nothing until something is opened, then one host for the document with no open shadow root', () => {
    const { realm, theme, hosts } = page()
    const layer = createPageLayer(realm, theme as LayerTheme)
    expect(hosts()).toEqual([])
    const one = layer.open(undefined, { modal: false })
    createPageLayer(realm, theme as LayerTheme).open(undefined, { modal: true })
    expect(hosts()).toHaveLength(1)
    expect(hosts()[0]?.shadowRoot).toBeNull()
    one.close()
  })

  it('opens a modal as an open dialog and anything else as a manual popover, and takes each out on close', () => {
    const { realm, theme } = page()
    const layer = createPageLayer(realm, theme as LayerTheme)
    const modal = layer.open(undefined, { modal: true })
    expect([modal.root.tagName, (modal.root as HTMLDialogElement).open]).toEqual(['DIALOG', true])
    const over = layer.open(undefined, { modal: false })
    expect([over.root.tagName, over.root.getAttribute('popover'), over.root.parentNode === modal.root]).toEqual(['DIV', 'manual', true])
    over.close()
    modal.close()
    modal.close()
    expect([over.root.isConnected, modal.root.isConnected]).toEqual([false, false])
  })

  it('closing a modal leaves what was opened over it shown, and more can be opened', () => {
    const { realm, theme } = page()
    const layer = createPageLayer(realm, theme as LayerTheme)
    let dismissed = 0
    const under = layer.open(undefined, { modal: true })
    const over = layer.open(undefined, { modal: true, onDismiss: () => { dismissed += 1 } })
    const menu = layer.open(undefined, { modal: false })
    under.close()
    const dialog = over.root as HTMLDialogElement
    expect([dialog.isConnected, dialog.open, menu.root.isConnected, dismissed]).toEqual([true, true, true, 0])
    const next = layer.open(undefined, { modal: true })
    expect((next.root as HTMLDialogElement).open).toBe(true)
    next.close()
    menu.close()
    over.close()
  })

  it('focuses the first control of a modal, keeps Tab inside it, and gives the focus back', () => {
    const { realm, document, theme } = page()
    const outside = button(document, 'outside')
    document.body.appendChild(outside)
    outside.focus()
    const content = document.createElement('div')
    const [first, last] = [button(document, 'first'), button(document, 'last')]
    content.append(first, last)
    const layer = createPageLayer(realm, theme as LayerTheme).open(content, { modal: true })
    const focused = (): string | null | undefined => (layer.root.getRootNode() as ShadowRoot).activeElement?.textContent
    expect(focused()).toBe('first')
    key(first, 'Tab', true)
    expect(focused()).toBe('last')
    key(last, 'Tab')
    expect(focused()).toBe('first')
    layer.close()
    expect(document.activeElement).toBe(outside)
  })

  it('keeps its keys and pointer events from the app, and tells the caller of Escape', () => {
    const { realm, document, theme } = page()
    const heard: string[] = []
    for (const type of ['keydown', 'click']) document.addEventListener(type, () => heard.push(type))
    let dismissed = 0
    const content = button(document, 'ok')
    const layer = createPageLayer(realm, theme as LayerTheme).open(content, { modal: true, onDismiss: () => { dismissed += 1 } })
    content.click()
    key(content, 'a')
    key(content, 'Escape')
    expect(heard).toEqual([])
    expect([dismissed, layer.root.isConnected]).toEqual([1, true])
  })

  it('tells the caller when the browser closes a modal itself', () => {
    const { realm, theme } = page()
    let dismissed = 0
    const layer = createPageLayer(realm, theme as LayerTheme).open(undefined, { modal: true, onDismiss: () => { dismissed += 1 } })
    ;(layer.root as HTMLDialogElement).close()
    expect([dismissed, layer.root.isConnected]).toEqual([1, false])
  })

  it('follows nativeTheme while open', () => {
    const { realm, theme } = page()
    const layer = createPageLayer(realm, theme as LayerTheme).open(undefined, { modal: false })
    expect(layer.root.getAttribute('data-theme')).toBe('light')
    theme.shouldUseDarkColors = true
    theme.emit('updated')
    expect(layer.root.getAttribute('data-theme')).toBe('dark')
    layer.close()
    expect(theme.listenerCount('updated')).toBe(0)
  })

  it('puts its host back in a document the app rewrote', () => {
    const { realm, document, theme, hosts } = page()
    const layer = createPageLayer(realm, theme as LayerTheme)
    layer.open(undefined, { modal: false }).close()
    hosts()[0]?.remove()
    const again = layer.open(undefined, { modal: false })
    expect(again.root.getRootNode()).not.toBe(document)
    expect(again.root.isConnected).toBe(true)
  })
})

const tick = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 10)) }

describe('a press that opened what the layer drew', () => {
  /** Whether the event was let through to the content and left with its default. */
  function through (type: string, init: object, before: Array<[string, object]> = []): boolean {
    const { realm, document, theme } = page()
    const content = button(document, 'ok')
    createPageLayer(realm, theme as LayerTheme).open(content, { modal: false })
    const view = document.defaultView as unknown as Record<string, typeof Event>
    const make = (name: string, more: object): Event => {
      const Kind = view[name.startsWith('key') ? 'KeyboardEvent' : 'MouseEvent'] as typeof Event
      return new Kind(name, { bubbles: true, composed: true, cancelable: true, ...more })
    }
    for (const [name, more] of before) content.dispatchEvent(make(name, more))
    let heard = false
    content.addEventListener(type, () => { heard = true })
    return content.dispatchEvent(make(type, init)) && heard
  }

  it.each(['Enter', ' '])('refuses a repeated %j', (name) => {
    expect(through('keydown', { key: name, repeat: true })).toBe(false)
    expect(through('keydown', { key: name })).toBe(true)
  })

  it('takes a repeated Escape as no dismissal', () => {
    const { realm, document, theme } = page()
    let dismissed = 0
    const content = button(document, 'ok')
    createPageLayer(realm, theme as LayerTheme).open(content, { modal: true, onDismiss: () => { dismissed += 1 } })
    const Event = (document.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent
    content.dispatchEvent(new Event('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true }))
    expect(dismissed).toBe(0)
    key(content, 'Escape')
    expect(dismissed).toBe(1)
  })

  it.each([['keypress', 'Enter'], ['keyup', ' ']])('refuses the %s of %j whose keydown was elsewhere', (type, name) => {
    expect(through(type, { key: name })).toBe(false)
    expect(through(type, { key: name }, [['keydown', { key: name }]])).toBe(true)
  })

  it('refuses a click whose press began before, the second of a double click too, and takes a script\'s', () => {
    expect(through('click', { detail: 1 })).toBe(false)
    expect(through('click', { detail: 2 }, [['mousedown', { detail: 2 }]])).toBe(false)
    expect(through('click', { detail: 1 }, [['mousedown', { detail: 1 }]])).toBe(true)
    expect(through('click', { detail: 0 })).toBe(true)
  })
})

describe('a layer the page takes away', () => {
  it('closes it and says so, or dismisses a modal that asked for nothing', async () => {
    const { realm, theme, hosts } = page()
    const layer = createPageLayer(realm, theme as LayerTheme)
    const heard: string[] = []
    const told = layer.open(undefined, { modal: true, onLost: () => heard.push('lost'), onDismiss: () => heard.push('no') })
    layer.open(undefined, { modal: true, onDismiss: () => heard.push('dismissed') })
    hosts()[0]?.remove()
    await tick()
    expect([heard, told.root.isConnected, theme.listenerCount('updated')]).toEqual([['lost', 'dismissed'], false, 0])
  })

  it('does not put a new modal inside one the page has just taken', () => {
    const { realm, theme, hosts } = page()
    const layer = createPageLayer(realm, theme as LayerTheme)
    const old = layer.open(undefined, { modal: true })
    hosts()[0]?.remove()
    const next = layer.open(undefined, { modal: true })
    expect([old.root.isConnected, next.root.isConnected, old.root.contains(next.root)]).toEqual([false, true, false])
  })
})

describe('a root element the page hides', () => {
  it('is shown before the modal asks for the focus', () => {
    const { realm, document, theme } = page()
    document.documentElement.style.display = 'none'
    const content = button(document, 'ok')
    let at = ''
    content.focus = () => { at = document.documentElement.style.display }
    createPageLayer(realm, theme as LayerTheme).open(content, { modal: true })
    expect(at).toBe('block')
  })

  it('is held shown while a modal is open, and given back after', async () => {
    const { realm, document, theme } = page()
    const root = document.documentElement
    root.style.display = 'none'
    const layer = createPageLayer(realm, theme as LayerTheme).open(undefined, { modal: true })
    expect([root.style.display, root.style.getPropertyPriority('display'), root.style.opacity]).toEqual(['block', 'important', '1'])
    root.style.display = 'none'
    await tick()
    expect(root.style.display).toBe('block')
    layer.close()
    expect([root.style.display, root.style.opacity]).toEqual(['none', ''])
  })
})
