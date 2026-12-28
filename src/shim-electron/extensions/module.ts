// The extensions of the app's sessions, put together for `factories.ts`: the realm's files (the app's own), the
// `webContents` of the app and the members a session has for extensions.

import type { Toolkit } from '../esm-link.js'
import { onDocumentStarting, setWrittenPages } from '../document-starting.js'
import { createExtensions, type ElectronExtensions, type ExtensionModel } from './extensions.js'
import type { Contents } from './host.js'
import type { ExtensionFiles } from './manifest.js'
import type { RealmGlobal } from '../seams.js'

interface FsModule {
  readonly existsSync: (path: string) => boolean
  readonly statSync: (path: string) => { isDirectory: () => boolean }
  readonly readFileSync: ((path: string, encoding: 'utf8') => string) & ((path: string) => Uint8Array)
  readonly mkdirSync: (path: string, options: { recursive: true }) => void
  readonly writeFileSync: (path: string, text: string) => void
}

interface CryptoModule { readonly createHash: (name: string) => { update: (data: string | Uint8Array) => { digest: () => Uint8Array } } }

export interface ExtensionModuleDeps {
  readonly tab: RealmGlobal
  readonly app: { getPath: (name: string) => string }
  /** The `AppCore` that the window model tells of each document. */
  readonly core: object
  readonly session: { readonly defaultSession: unknown }
  readonly fs: () => unknown
  readonly crypto: () => unknown
  readonly contents: () => unknown[]
  readonly realmOf: (contents: unknown) => RealmGlobal | undefined
  readonly task: (run: () => void) => void
  readonly report: (error: unknown) => void
  readonly modules: () => Toolkit | undefined
}

/** The `ExtensionFiles` over the realm's `fs` and `crypto`, read at each use. */
export function extensionFiles (fs: () => unknown, crypto: () => unknown): ExtensionFiles & { write: (path: string, text: string) => void } {
  const own = (): FsModule => {
    const found = fs() as FsModule | undefined
    if (found === undefined) throw new Error('this page has no files to load an extension from')
    return found
  }
  const attempt = <T>(run: () => T, otherwise: T): T => { try { return run() } catch { return otherwise } }
  return {
    exists: (path) => attempt(() => own().existsSync(path), false),
    isDirectory: (path) => attempt(() => own().statSync(path).isDirectory(), false),
    read: (path) => attempt<string | undefined>(() => own().readFileSync(path, 'utf8'), undefined),
    bytes: (path) => attempt<Uint8Array | undefined>(() => own().readFileSync(path), undefined),
    sha256: (data) => (crypto() as CryptoModule).createHash('sha256').update(data).digest(),
    write: (path, text) => {
      const files = own()
      files.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true })
      files.writeFileSync(path, text)
    }
  }
}

/** Gives every session of `deps.session` its `extensions` and the older members that answer the same. */
export function installExtensions (deps: ExtensionModuleDeps): ExtensionModel | undefined {
  const one = deps.session.defaultSession as object | undefined
  if (one === undefined) return undefined
  const shared = Object.getPrototypeOf(one) as object | null
  if (shared === null || shared === Object.prototype) return undefined
  const files = extensionFiles(deps.fs, deps.crypto)
  const model = createExtensions({
    env: {
      tab: deps.tab,
      files,
      task: deps.task,
      report: deps.report,
      modules: deps.modules,
      language: () => deps.tab.navigator?.language ?? 'en-US',
      contentsOf: (session) => (deps.contents() as Contents[]).filter((contents) => contents.session === session)
    },
    realmOf: (contents) => deps.realmOf(contents),
    folder: () => deps.app.getPath('userData'),
    own: (session) => session === one ? undefined : (session as { getStoragePath?: () => string | null }).getStoragePath?.() ?? undefined,
    write: files.write,
    persistent: (session) => (session as { isPersistent: () => boolean }).isPersistent()
  })
  onDocumentStarting<Contents>(deps.core, (contents) => { model.starting(contents) })
  setWrittenPages(deps.tab, model.pageAt)
  const api = (session: unknown): ElectronExtensions => model.of(session)
  Object.defineProperty(shared, 'extensions', { configurable: true, get (this: unknown) { return api(this) } })
  const members: Record<string, unknown> = {
    async loadExtension (this: unknown, path: string, options?: object) { return await api(this).loadExtension(path, options) },
    removeExtension (this: unknown, id: string) { api(this).removeExtension(id) },
    getExtension (this: unknown, id: string) { return api(this).getExtension(id) },
    getAllExtensions (this: unknown) { return api(this).getAllExtensions() }
  }
  // orivon:locked-global -- `shared` is the module's own object, never a page global
  for (const [name, member] of Object.entries(members)) Object.defineProperty(shared, name, { configurable: true, writable: true, value: member })
  return model
}
