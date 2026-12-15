// The Electron identity: what tells an app's code that it runs in Electron. Apps and the packages they use ask at
// module top (`process.versions.electron`, `process.type === 'renderer'`, an `Electron/` token in the user agent) and
// take their Electron branch on the answer, so the identity is set before any code of the app runs.
//
// Two scripts set it, one per kind of page, and never both:
// - In a page whose build placed the boot, the boot runs `identityStep` after the gate and before the runtime
//   script, from `config.identity`. Main's `process` inherits the page's, so it reads the same versions; the
//   runtime gives it `type` `'browser'` of its own.
// - In a page that imports `electron` and has no main, the build places the identity script first instead
//   (`identity-script.ts`, `@orivon/shim/electron/identity`), which reads its versions off its own tag
//   (`IdentityScriptAttributes` of `boot-contract.ts`).
//
// Only what the page's code reads changes. The `User-Agent` request header a server receives is the browser's own,
// with no `Electron/` token: `browserUserAgent` reads it for a request the shim itself sends.

import type { BootConfig, IdentityScriptAttributes } from './boot-contract.js'
import { electronVersion } from './generated/electron-exports.json'
import type { BootStep, ProcessLike, RealmGlobal } from './seams.js'

/** The function the identity script defines: sets the identity again, with other versions. */
export const IDENTITY_GLOBAL = '__orivonElectronIdentity'
/** An empty or missing version takes the default the identity script's own tag would: see `installIdentityScript`. */
export type IdentityFunction = (versions: { electron: string, chrome: string }) => void

/** The attributes of the identity script's tag, which hold its versions (`IdentityScriptAttributes` of `boot-contract.ts`). */
export const IDENTITY_ATTRIBUTES = { electron: 'data-orivon-electron', chrome: 'data-orivon-chrome' } as const satisfies Record<'electron' | 'chrome', keyof IdentityScriptAttributes>

/**
 * Kept on the user agent getter this file installs: the getter it reads the page's own string through, and the
 * version of its token. A registered symbol, so the boot's copy of this file and the identity script's find each
 * other's getter.
 */
const WRAPS = Symbol.for('orivon.electron.identity')

type Read = (this: unknown) => unknown
type UserAgentGetter = (() => string) & { [WRAPS]?: { readonly read: Read, readonly electron: string } }

/** `Chrome/<version>` of a user agent: the Chromium the tab runs. */
function chromiumOf (userAgent: string): string | undefined {
  return /(?:^|\s)Chrome\/(\S+)/.exec(userAgent)?.[1]
}

/** `userAgent` with an `Electron/<electron>` token where Electron writes it, before `Safari/`; as it is when it has one. */
function withElectronToken (userAgent: string, electron: string): string {
  if (/(?:^|\s)Electron\//.test(userAgent)) return userAgent
  const token = `Electron/${electron}`
  const safari = userAgent.search(/\sSafari\//)
  if (safari !== -1) return `${userAgent.slice(0, safari)} ${token}${userAgent.slice(safari)}`
  return userAgent === '' ? token : `${userAgent} ${token}`
}

/** How `navigator.userAgent` is read where nothing of this file is installed: the first descriptor up its chain. */
function pageUserAgent (navigator: object): Read | undefined {
  for (let at: object | null = navigator; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(at, 'userAgent')
    if (descriptor === undefined) continue
    const ours = (descriptor.get as UserAgentGetter | undefined)?.[WRAPS]
    if (ours !== undefined) return ours.read
    if (descriptor.get !== undefined) return descriptor.get
    const value: unknown = descriptor.value
    return () => value
  }
  return undefined
}

/** The browser's own user agent, with no token of this file's: what a server receives from the browser. `''` where there is none. */
export function browserUserAgent (navigator: object | undefined): string {
  const read = navigator === undefined ? undefined : pageUserAgent(navigator)
  return read === undefined ? '' : String(read.call(navigator))
}

/**
 * Makes `navigator.userAgent` answer the page's own string with the token: an own getter on the navigator, which
 * reads the string at each read through the getter it found (with the navigator as its receiver, as a browser's own
 * getter requires), so a later change of the browser's string shows. An app may replace it.
 */
function giveToken (navigator: object, electron: string): void {
  const installed = (Object.getOwnPropertyDescriptor(navigator, 'userAgent')?.get as UserAgentGetter | undefined)?.[WRAPS]
  if (installed?.electron === electron) return
  const read = pageUserAgent(navigator)
  if (read === undefined) return
  const get: UserAgentGetter = () => withElectronToken(String(read.call(navigator)), electron)
  get[WRAPS] = { read, electron }
  Object.defineProperty(navigator, 'userAgent', { configurable: true, enumerable: true, get })
}

/**
 * Adds the two versions to `process.versions` in place, so code that kept the object as it loaded reads them too;
 * where that object takes no new key, `process.versions` becomes a copy that holds every version and the two.
 */
function giveVersions (process: ProcessLike, added: Readonly<Record<string, string>>): void {
  const versions = process.versions
  try {
    Object.assign(versions, added)
  } catch {
    // A frozen object: the copy below.
  }
  if (Object.entries(added).some(([name, version]) => versions[name] !== version)) process.versions = { ...versions, ...added }
}

/**
 * Sets the Electron identity on `global`'s realm. With `identify`: `process.versions.electron` and `.chrome`
 * (beside every version it had), `process.type` `'renderer'`, and one `Electron/<electron>` token in
 * `navigator.userAgent` as the page reads it. A `chrome` of `''` answers the Chromium the tab runs, as the `Chrome/`
 * token of its user agent names it (none is set where the user agent names none). Without `identify`, nothing.
 * A second call with the same versions changes nothing; one with other versions takes them, still with one token.
 *
 * Where the realm has no `process` (a tab whose site has not been granted its permissions), only the user agent is
 * set, and a `process` that appears later is left as it is. The browser gives a page its `process` before the
 * page's first script or not at all in that load (a grant is read at the reload, which runs this again); hearing it
 * arrive would take an accessor on the global `process`, which the browser's own install and an app's replacement
 * would both meet.
 */
export function applyIdentity (global: RealmGlobal, identity: BootConfig['identity']): void {
  if (!identity.identify) return
  const navigator = global.navigator
  const userAgent = navigator === undefined ? '' : String(navigator.userAgent)
  if (navigator !== undefined) giveToken(navigator, identity.electron)
  const process = global.process
  if (process === undefined) return
  const chrome = identity.chrome === '' ? chromiumOf(userAgent) : identity.chrome
  giveVersions(process, chrome === undefined ? { electron: identity.electron } : { electron: identity.electron, chrome })
  process.type = 'renderer'
}

/** The boot's step: the identity `config.identity` gives, set before the runtime script is evaluated. */
export const identityStep: BootStep = (env) => { applyIdentity(env.global, env.config.identity) }

/**
 * What the identity script does as its tag runs it: reads its versions off its own tag (`document.currentScript`),
 * an attribute left out or empty taking the Electron this package follows (`generated/electron-exports.json`) and
 * the tab's own Chromium; sets the identity; and defines `globalThis.__orivonElectronIdentity`, which sets it again
 * with other versions.
 */
export function installIdentityScript (global: RealmGlobal): void {
  const tag = global.document?.currentScript ?? null
  const read = (name: string): string => tag?.getAttribute(name) ?? ''
  const given = (version: unknown): string => typeof version === 'string' ? version : ''
  const identify: IdentityFunction = ({ electron, chrome }) => {
    applyIdentity(global, { electron: given(electron) === '' ? electronVersion : given(electron), chrome: given(chrome), identify: true })
  }
  // A plain assignment: the page may replace it, as it may any global the package installs.
  global[IDENTITY_GLOBAL] = identify
  identify({ electron: read(IDENTITY_ATTRIBUTES.electron), chrome: read(IDENTITY_ATTRIBUTES.chrome) })
}
