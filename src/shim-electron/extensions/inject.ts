// The content scripts of an extension in the app's own pages. Each extension has a scope of its own in each page (a
// generator whose `eval` keeps what the scripts declare), with a `chrome` of its own. The page's `window` and DOM are
// the same ones, so what a script writes on `window` the page reads: Chrome's isolated world keeps it apart.

import { addStyle } from '../insert-css.js'
import type { ExtensionEnv, Loaded, PageTarget } from './host.js'
import { joined, matchPattern, type ContentScript } from './manifest.js'
import { createChrome, contentContext } from './chrome-api.js'
import { extensionPath } from './pages.js'
import { extensionLinker, withImports } from './modules.js'
import type { Linker } from '../esm-link.js'
import { fetchWith } from './resources.js'
import type { RealmGlobal } from '../seams.js'
import { end } from './hub.js'

/** The scope's `eval`, run in the page's realm. It is sloppy code, so a script's `var` and functions stay in the scope. */
const WORLD = '(function (chrome, browser, fetch, __ovImport) { var next = (function* () { var code = yield; for (;;) { try { code = yield { value: eval(code) } } ' +
  'catch (error) { code = yield { error: error } } } })(); next.next(); return function (code) { return next.next(code).value } })'

export interface World {
  /** Runs `code` in the scope; what it throws is thrown. */
  readonly run: (code: string) => unknown
}

const worlds = new WeakMap<object, Map<Loaded, World>>()

const realmEval = (realm: RealmGlobal): ((code: string) => unknown) => (realm as unknown as { eval: (code: string) => unknown }).eval

/** The content script scope of `loaded` in `page`, made on first use. */
export function worldOf (env: ExtensionEnv, loaded: Loaded, page: PageTarget): World {
  // By document: a window keeps its `window` object from one page to the next, and a scope is of the page it was made in.
  const document = (page.realm.document ?? page.realm) as object
  let of = worlds.get(document)
  if (of === undefined) { of = new Map(); worlds.set(document, of) }
  let world = of.get(loaded)
  if (world === undefined) {
    const context = contentContext(env, loaded, page)
    const chrome = createChrome(env, loaded, context)
    const make = realmEval(page.realm)(WORLD) as (chrome: unknown, browser: unknown, fetch: unknown, importer: unknown) => (code: string) => { value?: unknown, error?: unknown }
    const own = (page.realm as unknown as { fetch?: unknown }).fetch
    // `import()` of a content script: a module of the extension, evaluated in this scope so it has the same `chrome`.
    let linker: Linker | undefined
    const importer = async (specifier: unknown, options?: unknown): Promise<unknown> => {
      linker ??= extensionLinker(env, loaded, (code) => world?.run(code))
      if (linker === undefined) throw new TypeError(`Failed to fetch dynamically imported module: ${String(specifier)}`)
      return await linker.import(specifier, loaded.extension.url, options)
    }
    const step = make(chrome, chrome, fetchWith(page.realm as object, own, (address) => extensionPath(address, loaded), env.files), importer)
    world = {
      run: (code) => {
        // `window.chrome` in an isolated world is the extension's: the page's own is not that object.
        const answer = step(withImports(env, code, '__ovImport').code.replace(/\b(?:window|self|globalThis)(?:\?\.|\.)chrome\b/g, 'chrome'))
        if ('error' in answer) throw answer.error
        return answer.value
      }
    }
    of.set(loaded, world)
    ;(page.realm as unknown as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.('pagehide', () => { end(loaded.contexts, context) })
  }
  return world
}

/** Whether `script` runs in the page of `address`, as its `matches` and `exclude_matches` say. */
export function matches (script: Pick<ContentScript, 'matches' | 'excludeMatches'>, address: string): boolean {
  const any = (patterns: readonly string[]): boolean => patterns.some((pattern) => {
    const test = matchPattern(pattern)
    return typeof test === 'function' && test(address)
  })
  return any(script.matches) && !any(script.excludeMatches)
}

type Phase = ContentScript['runAt']

/** The text of `script`'s files, one after another, so a declaration of one is seen by the next. */
function source (env: ExtensionEnv, loaded: Loaded, names: readonly string[]): string {
  return names.map((name) => env.files.read(joined(loaded.extension.path, name)) ?? '').join('\n;\n')
}

function runScript (env: ExtensionEnv, loaded: Loaded, page: PageTarget, script: ContentScript): void {
  if (script.js.length === 0) return
  const code = source(env, loaded, script.js)
  try {
    if (script.world === 'MAIN') realmEval(page.realm)(code)
    else worldOf(env, loaded, page).run(code)
  } catch (error) {
    env.report(error)
  }
}

/** Runs the content scripts of `loaded` in the page of `page`, each at its `run_at`; CSS goes in at once. */
export function injectPage (env: ExtensionEnv, loaded: Loaded, page: PageTarget): void {
  const address = page.url()
  if (/^file:/i.test(address) && !loaded.allowFileAccess) return
  const scripts = [...loaded.read.contentScripts, ...loaded.registered.values()]
    .filter((script) => (page.frameId === 0 || script.allFrames) && (matches(script, address) || (script.matchAboutBlank && /^about:/i.test(address) && page.frameId !== 0)))
  if (scripts.length === 0) return
  for (const script of scripts) {
    if (script.css.length > 0) addStyle(page.realm, source(env, loaded, script.css))
  }
  const run = (phase: Phase): void => { for (const script of scripts) if (script.runAt === phase) runScript(env, loaded, page, script) }
  run('document_start')
  const later = (): void => {
    run('document_end')
    setTimeout(() => { run('document_idle') }, 0)
  }
  const document = page.realm.document
  if (document !== undefined && document.readyState === 'loading') {
    ;(page.realm as unknown as { addEventListener: (type: string, listener: () => void, options: object) => void }).addEventListener('DOMContentLoaded', later, { once: true })
  } else {
    later()
  }
}

/** The frames of a page that are frames of the page's own, not the shim's windows, views or extension pages. */
export function ownFrames (realm: RealmGlobal): HTMLIFrameElement[] {
  return [...realm.document?.querySelectorAll?.('iframe, frame') ?? []].filter((frame) =>
    ![...frame.attributes].some((attribute) => attribute.name.startsWith('data-orivon-'))) as HTMLIFrameElement[]
}
