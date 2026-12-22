// `session.registerPreloadScript` and its siblings: the scripts of the app's bundle that run in every page of a session
// before the window's own preload. The list is the session's; a page asks for it as it is let go (`page-hold.ts`).
//
// A build turns each file into a bundle of its own and lists it by its source path (`BootConfig.preloads`), so a path
// it did not list is refused by name: nothing in a tab can bundle a file at run time. A `service-worker` script is
// refused, as a tab runs no preload in a service worker.

import type { BundleRef } from './boot-contract.js'
import { refuse } from './errors.js'

/** One registered script, as `getPreloadScripts` answers it. */
export interface PreloadScript {
  readonly type: 'frame' | 'service-worker'
  readonly id: string
  readonly filePath: string
}

export interface PreloadRegistration {
  readonly type?: unknown
  readonly id?: unknown
  readonly filePath?: unknown
}

/** The bundle of the file at `path`, or the refusal of a path the build did not list, naming `api`. */
export type FindPreload = (api: string, path: string) => BundleRef

export interface PreloadScripts {
  register: (script: PreloadRegistration) => string
  unregister: (id: string) => void
  list: () => PreloadScript[]
  set: (paths: readonly string[]) => void
  paths: () => string[]
  /** The bundles of the `frame` scripts, in the order registered. */
  bundles: () => BundleRef[]
}

export function createPreloadScripts (find: FindPreload | undefined): PreloadScripts {
  let scripts: Array<PreloadScript & { readonly bundle: BundleRef }> = []

  /** What a registration would add, checked as Electron checks it; nothing is added. */
  const read = (api: string, given: PreloadRegistration, others: readonly PreloadScript[]): PreloadScript & { readonly bundle: BundleRef } => {
    if (typeof given !== 'object' || given === null) throw new TypeError(`${api}: the script must be an object`)
    const { type, filePath } = given
    if (type !== 'frame' && type !== 'service-worker') throw new TypeError(`${api}: 'type' must be 'frame' or 'service-worker'`)
    if (typeof filePath !== 'string') throw new TypeError(`${api}: 'filePath' must be a string`)
    const id = typeof given.id === 'string' && given.id !== '' ? given.id : crypto.randomUUID()
    if (others.some((script) => script.id === id)) throw new Error(`Cannot register preload script with existing ID '${id}'`)
    if (!filePath.startsWith('/')) throw new Error(`Preload script must have absolute path: ${filePath}`)
    if (type === 'service-worker') throw refuse(api, 'desktop-shell', `${api}('${filePath}'): a tab runs no preload script in a service worker.`)
    if (find === undefined) throw refuse(api, 'desktop-shell', `${api}('${filePath}'): this page was not built from an app's main process, so no file of it was bundled as a preload script.`)
    return { type, id, filePath, bundle: find(api, filePath) }
  }

  return {
    register: (given) => {
      const script = read('session.registerPreloadScript', given, scripts)
      scripts.push(script)
      return script.id
    },
    unregister: (id) => {
      if (!scripts.some((script) => script.id === id)) throw new Error(`Cannot unregister preload script with non-existing ID '${String(id)}'`)
      scripts = scripts.filter((script) => script.id !== id)
    },
    list: () => scripts.map(({ type, id, filePath }) => ({ type, id, filePath })),
    // Every path is checked before any script is replaced.
    set: (paths) => {
      if (!Array.isArray(paths)) throw new TypeError('session.setPreloads: the preloads must be an array of paths')
      const next = (paths as readonly string[]).map((filePath) => read('session.setPreloads', { type: 'frame', filePath }, []))
      scripts = [...scripts.filter((script) => script.type !== 'frame'), ...next]
    },
    paths: () => scripts.filter((script) => script.type === 'frame').map((script) => script.filePath),
    bundles: () => scripts.filter((script) => script.type === 'frame').map((script) => script.bundle)
  }
}
