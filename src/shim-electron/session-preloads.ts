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
  register: (...given: [PreloadRegistration]) => string
  unregister: (...given: [string]) => void
  list: () => PreloadScript[]
  set: (paths: readonly string[]) => void
  paths: () => string[]
  /** The bundles of the `frame` scripts, in the order registered. */
  bundles: () => BundleRef[]
}

/** Gin's `TypeError` for an argument it cannot convert: only a string, `null` and `undefined` show in it. */
function refusedArgument (given: readonly unknown[]): TypeError {
  if (given.length === 0) return new TypeError('Insufficient number of arguments.')
  const [value] = given
  const shown = value === undefined || value === null ? String(value) : typeof value === 'string' ? value : ''
  return new TypeError(`Error processing argument at index 0, conversion failure from ${shown}`)
}

type Listed = PreloadScript & { readonly bundle?: BundleRef | undefined }

export function createPreloadScripts (find: FindPreload | undefined): PreloadScripts {
  let scripts: Listed[] = []

  /** Adds a registration, checked in Electron's order. `deprecated`, a path that is not absolute is logged and listed, as `setPreloads` has it. */
  const add = (api: string, given: readonly unknown[], deprecated: boolean): string => {
    const script = given[0] as PreloadRegistration
    if (typeof script !== 'object' || script === null) throw refusedArgument(given)
    const { type, filePath } = script
    if ((type !== 'frame' && type !== 'service-worker') || typeof filePath !== 'string') throw refusedArgument(given)
    const id = typeof script.id === 'string' ? script.id : crypto.randomUUID()
    if (scripts.some((each) => each.id === id)) throw new Error(`Cannot register preload script with existing ID '${id}'`)
    if (!filePath.startsWith('/')) {
      if (!deprecated) throw new Error(`Preload script must have absolute path: ${filePath}`)
      console.error(`preload script must have absolute path: ${filePath}`)
      scripts.push({ type, id, filePath })
      return id
    }
    if (type === 'service-worker') throw refuse(api, 'desktop-shell', `${api}('${filePath}'): a tab runs no preload script in a service worker.`)
    if (find === undefined) throw refuse(api, 'desktop-shell', `${api}('${filePath}'): this page was not built from an app's main process, so no file of it was bundled as a preload script.`)
    scripts.push({ type, id, filePath, bundle: find(api, filePath) })
    return id
  }

  return {
    register: (...given) => add('session.registerPreloadScript', given, false),
    unregister: (...given) => {
      const [id] = given as unknown[]
      if (typeof id !== 'string') throw refusedArgument(given)
      if (!scripts.some((script) => script.id === id)) throw new Error(`Cannot unregister preload script with non-existing ID '${id}'`)
      scripts = scripts.filter((script) => script.id !== id)
    },
    list: () => scripts.map(({ type, id, filePath }) => ({ type, id, filePath })),
    // Electron takes the `frame` scripts out and then registers each path in turn.
    set: (paths) => {
      scripts = scripts.filter((script) => script.type !== 'frame')
      paths.map((filePath) => add('session.setPreloads', [{ type: 'frame', filePath }], true))
    },
    paths: () => scripts.filter((script) => script.type === 'frame').map((script) => script.filePath),
    bundles: () => scripts.flatMap((script) => script.type === 'frame' && script.bundle !== undefined ? [script.bundle] : [])
  }
}
