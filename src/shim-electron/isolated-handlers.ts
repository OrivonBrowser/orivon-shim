// The `on...` attributes of an isolated page (`isolated-page.ts`), which the site's policy keeps the browser from running:
// each is evaluated, as the page's scripts are, into the handler the browser would have made of it, and set as the element's
// own. The attribute stays as the page wrote it, and one written later, or taken away, is followed.

import { renameLocation } from './isolated-location.js'

type View = Window & typeof globalThis
type Handler = ((this: unknown, ...args: unknown[]) => unknown) | null

/** The events a script fires in the same task as it writes the element (`button.click()`), before the page's changes are told of. */
const SYNCHRONOUS = ['click', 'dblclick', 'submit', 'reset', 'invalid', 'input', 'change', 'focus', 'blur', 'focusin', 'keydown', 'keyup', 'mousedown', 'mouseup']

/** Runs the attributes of `view`'s document from here on. One for a `load` or an `error` of an element waits for `ran`, the page's scripts: it calls what they define. */
export function runAttributes (view: View, ran: Promise<void>): void {
  const { document } = view
  const names: string[] = []
  // `<body>` has the window's handlers besides those of every element.
  for (let at = view.HTMLBodyElement.prototype as object | null; at !== null; at = Object.getPrototypeOf(at) as object | null) names.push(...Object.getOwnPropertyNames(at).filter((name) => name.startsWith('on')))
  const selector = names.map((name) => `[${name}]`).join(',')
  /** The text each handler set here was made of: one the page put in its place stays. */
  const made = new WeakMap<Element, Map<string, string | null>>()
  let started = false

  const handlerOf = (element: Element, name: string, code: string): Handler => {
    // What the browser puts in the scope of such a handler: the element, the form that owns it and the document.
    const scope = { element, form: (element as Partial<HTMLInputElement>).form ?? {}, document }
    // An `onerror` of the window's, which `<body>` has, is told more than an event.
    const given = name === 'onerror' && element.localName === 'body' ? 'event, source, lineno, colno, error' : 'event'
    try {
      const make = view.eval(`(function (__orivonScope) { with (__orivonScope.document) with (__orivonScope.form) with (__orivonScope.element) return function ${name} (${given}) {\n${renameLocation(code)}\n} })`) as (scope: object) => Handler
      return make(scope)
    } catch (error) {
      view.reportError(error)
      return null
    }
  }
  /** Whether what `element` loads has come, or failed, already: its event went by with nobody to hear it. */
  const passed = (element: Element, name: string): boolean => {
    const { complete, naturalWidth, sheet } = element as Partial<HTMLImageElement & HTMLLinkElement>
    if (complete === true && element.localName === 'img' && element.hasAttribute('src')) return (naturalWidth === 0) === (name === 'onerror')
    return name === 'onload' && sheet !== undefined && sheet !== null
  }
  const arm = (element: Element, name: string): void => {
    const code = element.getAttribute(name)
    const known = made.get(element) ?? new Map<string, string | null>()
    made.set(element, known)
    if ((known.get(name) ?? null) === code || !(name in element)) return
    known.set(name, code)
    const target = element as unknown as Record<string, Handler>
    if (code === null) { target[name] = null; return }
    if (started || element.localName === 'body' || (name !== 'onload' && name !== 'onerror')) { target[name] = handlerOf(element, name, code); return }
    void ran.then(() => {
      if (known.get(name) !== code) return
      const late = passed(element, name)
      const handler = target[name] = handlerOf(element, name, code)
      if (late) try { handler?.call(element, new view.Event(name.slice(2))) } catch (error) { view.reportError(error) }
    })
  }
  const armAll = (element: Element): void => { for (const { name } of Array.from(element.attributes)) if (name.startsWith('on')) arm(element, name) }
  const scan = (root: ParentNode): void => {
    if (root.nodeType === 1) armAll(root as Element)
    for (const element of root.querySelectorAll(selector)) armAll(element)
  }

  void ran.then(() => { started = true })
  for (const type of SYNCHRONOUS) {
    view.addEventListener(type, (event) => { for (const each of event.composedPath()) if (each instanceof view.Element) armAll(each) }, { capture: true, passive: true })
  }
  new view.MutationObserver((records) => {
    for (const { type, target, attributeName, addedNodes } of records) {
      if (type === 'attributes') arm(target as Element, attributeName ?? '')
      else for (const node of addedNodes) if (node.nodeType === 1) scan(node as Element)
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: names })
  scan(document)
}
