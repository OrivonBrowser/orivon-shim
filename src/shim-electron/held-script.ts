// The scripts of a document the app is given as text: held by type as a build holds a page's (`seams.ts`), then run by the
// page host in their order. The site's policy runs no inline script and allows `eval`, so the text of one is evaluated in
// the page's global scope, and its top-level `let` and `const` are its own.

import { HELD_KIND_ATTRIBUTE, HELD_SCRIPT_TYPE } from './seams.js'

type View = Window & typeof globalThis

const RUNNABLE = /^(|text\/javascript|application\/javascript|module)$/i
const IMPORTS = /^\s*(import[\s{*'"]|export[\s{*])|[;\n]\s*(import|export)[\s{*'"]/

/** Gives every script of `document` a browser would run the held type. */
export function holdScripts (document: Document): void {
  for (const script of Array.from(document.querySelectorAll('script'))) {
    const type = (script.getAttribute('type') ?? '').trim()
    if (!RUNNABLE.test(type)) continue
    script.setAttribute(HELD_KIND_ATTRIBUTE, type.toLowerCase() === 'module' ? 'module' : 'classic')
    script.setAttribute('type', HELD_SCRIPT_TYPE)
  }
}

/** Evaluates `code`, the text of the held script `held`, in the page `view`; `name` is what a stack trace calls it. A module runs only where it imports nothing. */
export function evaluateHeld (view: View, held: HTMLScriptElement, code: string, name: string): void {
  const module = held.getAttribute(HELD_KIND_ATTRIBUTE) === 'module'
  if (module && IMPORTS.test(code)) {
    throw new Error(`${name} is a module the app makes at run time, and it imports or exports: the Web3site's policy runs no such script.`)
  }
  const { document } = view
  Object.defineProperty(document, 'currentScript', { configurable: true, get: () => module ? null : held })
  try {
    view.eval(`${module ? `(async () => {'use strict';${code}\n})()` : code}\n//# sourceURL=${name}`)
  } finally { delete (document as { currentScript?: unknown }).currentScript }
}
