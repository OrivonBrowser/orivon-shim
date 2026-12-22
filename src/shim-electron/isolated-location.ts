// `location` in an isolated page (`isolated-page.ts`). The browser would take the frame alone to an address a script writes
// there, under the site's policy, and the tab would not know; and what a script reads there is the frame's own
// `about:srcdoc`. A `location` cannot be replaced in a page, so the code the agent runs (scripts, `on...` attributes, main's
// `executeJavaScript`) is given another name for it, a global of the page: it reads the address the app knows the page by,
// and an address written there goes to the tab, as a link pressed does. Code that is not the agent's to run (an `eval` of
// the page's, `new Function`) has the frame's own.

import { Parser, type Node } from 'acorn'

/** The global that stands for `location`. */
export const LOCATION = '__orivonLocation'

type Any = Node & Record<string, any>

/** The names a page has for its own window; `top` and `parent` are the tab in a frame, and the page itself in a window. */
const WINDOWS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames'])

const childrenOf = (node: Any): Any[] => Object.entries(node).flatMap(([key, value]) => key === 'type' ? [] : Array.isArray(value) ? value : [value])
  .filter((each): each is Any => typeof each === 'object' && each !== null && typeof (each as Any).type === 'string')

/** Whether `node` is written as this page's window or document: `self`, `window.top`, `window.document`. */
function names (node: Any, set: ReadonlySet<string>): boolean {
  if (node.type === 'Identifier') return set.has(node.name)
  return node.type === 'MemberExpression' && set.has(memberOf(node) ?? '') && names(node.object, WINDOWS)
}

/** The name a member expression reads: `a.b` and `a['b']`. */
function memberOf (node: Any): string | undefined {
  if (node.computed !== true) return node.property.name
  return node.property.type === 'Literal' && typeof node.property.value === 'string' ? node.property.value : undefined
}
const PLACES: ReadonlySet<string> = new Set([...WINDOWS, 'document'])

/** `source`, a classic script or the body of a handler, with each `location` of the page's read and written under `LOCATION`; `source` itself where it has none, or does not parse. */
export function renameLocation (source: string): string {
  if (!/\blocation\b/.test(source)) return source
  let program: Any
  try {
    program = Parser.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: true }) as Any
  } catch { return source }
  const members: Any[] = []
  const bare: Array<{ readonly at: Any, readonly short: boolean }> = []
  /** A name the text binds itself is its own. */
  let bound = false
  const pattern = (node: Any | null): void => {
    if (node === null) return
    if (node.type === 'Identifier') { if (node.name === 'location') bound = true } else if (node.type === 'Property') pattern(node.value)
    else if (node.type === 'AssignmentPattern') pattern(node.left)
    else if (node.type === 'RestElement') pattern(node.argument)
    else if (node.type === 'ObjectPattern') node.properties.forEach(pattern)
    else if (node.type === 'ArrayPattern') node.elements.forEach(pattern)
  }
  const visit = (node: Any): void => {
    if (node.type === 'VariableDeclarator') pattern(node.id)
    else if (node.type === 'CatchClause') pattern(node.param)
    if (Array.isArray(node.params)) node.params.forEach(pattern)
    if (/^(Function|Class)/.test(node.type) && node.id != null) pattern(node.id)
    if (node.type === 'MemberExpression' && memberOf(node) === 'location' && names(node.object, PLACES)) { members.push(node); return }
    if (node.type === 'Identifier' && node.name === 'location') bare.push({ at: node, short: false })
    if (node.type === 'Property' && node.shorthand === true) {
      if (node.value.type === 'Identifier' && node.value.name === 'location') bare.push({ at: node.value, short: true })
      else if (node.value.type === 'AssignmentPattern') visit(node.value.right)
      return
    }
    for (const child of childrenOf(node)) {
      // The name of a member, a key or a label is no reference.
      if (child === node.property && node.type === 'MemberExpression' && node.computed !== true) continue
      if (child === node.key && node.computed !== true) continue
      if (child === node.label) continue
      visit(child)
    }
  }
  visit(program)
  const edits = [...members.map((at) => ({ at, short: false })), ...bound ? [] : bare].sort((one, two) => two.at.start - one.at.start)
  let out = source
  for (const { at, short } of edits) out = out.slice(0, at.start) + (short ? `location: ${LOCATION}` : LOCATION) + source.slice(at.start, at.end).replace(/[^\n]/g, '') + out.slice(at.end)
  return out
}

export interface LocationDeps {
  /** The address the app knows the page by. */
  readonly address: string
  /** What an address the page writes is read against, or `undefined` where nothing relative leads anywhere. */
  readonly base: () => string | undefined
  readonly go: (address: string) => void
  readonly reload: () => void
}

/** Gives `view` the global that stands for its `location`. */
export function placeLocation (view: Window & typeof globalThis, { address, base, go, reload }: LocationDeps): void {
  const at = (): URL => {
    const url = new view.URL(address)
    if (view.location.hash !== '') url.hash = view.location.hash
    return url
  }
  const to = (value: unknown): void => {
    const text = String(value)
    if (text.startsWith('#')) { view.location.hash = text; return }
    let url: URL
    try { url = new view.URL(text, base()) } catch { throw new view.DOMException(`Failed to set the 'href' property on 'Location': '${text}' is not a valid URL.`, 'SyntaxError') }
    const here = at()
    if (url.hash !== '' && url.href.replace(/#.*$/s, '') === here.href.replace(/#.*$/s, '')) view.location.hash = url.hash
    else go(url.href)
  }
  const place = { assign: to, replace: to, reload, toString: () => at().href }
  Object.defineProperty(place, 'href', { enumerable: true, get: () => at().href, set: to })
  Object.defineProperty(place, 'origin', { enumerable: true, get: () => at().origin })
  Object.defineProperty(place, 'hash', { enumerable: true, get: () => at().hash, set: (value: unknown) => { view.location.hash = String(value) } })
  for (const part of ['protocol', 'host', 'hostname', 'port', 'pathname', 'search'] as const) {
    // orivon:locked-global -- `place` is the location stand-in built here, never a page global
    Object.defineProperty(place, part, {
      enumerable: true,
      get: () => at()[part],
      set: (value: unknown) => {
        const url = at()
        url[part] = String(value)
        go(url.href)
      }
    })
  }
  // orivon:locked-global -- a name of the shim's own on the page's window, which nothing else defines
  Object.defineProperty(view, LOCATION, { get: () => place, set: to })
}
