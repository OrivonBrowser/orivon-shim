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
