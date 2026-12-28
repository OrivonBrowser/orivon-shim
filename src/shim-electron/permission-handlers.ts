// `session.setPermissionRequestHandler` and `setPermissionCheckHandler`: the app's own word on what its pages ask for,
// heard before the browser's. A handler that says no refuses the call as a person would; one that says yes leaves the
// question to the browser, which asks the person as it always does.

import type { StorageRealm } from './session-storage.js'

export interface PermissionHandlers {
  readonly request?: ((contents: unknown, permission: string, callback: (allowed: unknown) => void, details: object) => void) | undefined
  readonly check?: ((contents: unknown, permission: string, origin: string, details: object) => unknown) | undefined
}

export interface PermissionDeps {
  /** The handlers of the page's session, read at each call. */
  readonly handlers: () => PermissionHandlers | undefined
  readonly contents: unknown
  readonly report: (error: unknown) => void
}

/** The name Electron's check handler is given for what `permissions.query` calls `name`. */
const CHECKED: Readonly<Record<string, string>> = {
  camera: 'media', microphone: 'media', 'clipboard-write': 'clipboard-sanitized-write'
}

/** Whether the app lets `permission` through: at once where its handler answers at once. */
function decide (realm: StorageRealm, deps: PermissionDeps, permission: string, details: Record<string, unknown>): boolean | Promise<boolean> {
  const handlers = deps.handlers()
  const origin = String(realm.location?.origin ?? '')
  const told = { isMainFrame: realm.parent === undefined || realm.parent === realm, requestingUrl: String(realm.location?.href ?? ''), ...details }
  try {
    if (handlers?.request !== undefined) {
      let answer: boolean | undefined
      let later: (allowed: boolean) => void = () => {}
      handlers.request(deps.contents, permission, (allowed) => {
        answer = allowed === true
        later(answer)
      }, told)
      return answer ?? new Promise<boolean>((resolve) => { later = resolve })
    }
    return handlers?.check === undefined || handlers.check(deps.contents, permission, origin, told) !== false
  } catch (error) {
    deps.report(error)
    return false
  }
}

const refusal = (realm: StorageRealm): Error => {
  const Exception = (realm.DOMException ?? DOMException) as typeof DOMException
  return new Exception('Permission denied', 'NotAllowedError')
}

export function installPermissionHandlers (realm: StorageRealm, deps: PermissionDeps): void {
  const navigator = realm.navigator as Record<string, any> | undefined

  /** `target[name]`, asked of the app first: `denied` answers for a call it refuses. `onReceiver`: a method of a prototype, run on the object it is called on. */
  const gate = (target: Record<string, any> | undefined, name: string, permission: (args: unknown[]) => [string, Record<string, unknown>], denied: (args: unknown[]) => unknown, onReceiver = false): void => {
    const own = target?.[name] as ((...args: unknown[]) => unknown) | undefined
    if (target === undefined || typeof own !== 'function') return
    target[name] = function (this: unknown, ...args: unknown[]): unknown {
      const [kind, details] = permission(args)
      const allowed = decide(realm, deps, kind, details)
      const receiver = onReceiver ? this : target
      if (typeof allowed === 'boolean') return allowed ? own.apply(receiver, args) : denied(args)
      return allowed.then((yes) => yes ? own.apply(receiver, args) : denied(args))
    }
  }

  const rejected = async (): Promise<never> => { throw refusal(realm) }
  gate(navigator?.mediaDevices, 'getUserMedia', ([constraints]) => {
    const wanted = (constraints ?? {}) as { audio?: unknown, video?: unknown }
    return ['media', { mediaTypes: [...wanted.video ? ['video'] : [], ...wanted.audio ? ['audio'] : []] }]
  }, rejected)
  gate(navigator?.mediaDevices, 'getDisplayMedia', () => ['display-capture', {}], rejected)
  gate(navigator, 'requestMIDIAccess', ([options]) => [(options as { sysex?: unknown } | undefined)?.sysex === true ? 'midiSysex' : 'midi', {}], rejected)
  gate(realm.Notification as Record<string, any> | undefined, 'requestPermission', () => ['notifications', {}], async ([callback]) => {
    if (typeof callback === 'function') (callback as (answer: string) => void)('denied')
    return 'denied'
  })
  gate(realm.Element?.prototype as Record<string, any> | undefined, 'requestFullscreen', () => ['fullscreen', {}], rejected, true)

  // The position calls answer through callbacks, and `watchPosition` answers a number at once.
  const geolocation = navigator?.geolocation as Record<string, any> | undefined
  if (geolocation !== undefined) {
    const refused = (callback: unknown): void => {
      if (typeof callback !== 'function') return
      queueMicrotask(() => { (callback as (error: object) => void)({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }) })
    }
    const ask = (): boolean | Promise<boolean> => decide(realm, deps, 'geolocation', {})
    const once = geolocation.getCurrentPosition as ((...args: unknown[]) => void) | undefined
    if (typeof once === 'function') {
      geolocation.getCurrentPosition = (...args: unknown[]): void => {
        void Promise.resolve(ask()).then((yes) => { if (yes) once.apply(geolocation, args); else refused(args[1]) })
      }
    }
    const watch = geolocation.watchPosition as ((...args: unknown[]) => number) | undefined
    const clear = geolocation.clearWatch as ((id: number) => void) | undefined
    if (typeof watch === 'function' && typeof clear === 'function') {
      /** The watches that waited for the app's answer: the number the page was given, and the browser's. */
      const waited = new Map<number, number | undefined>()
      let made = 0
      geolocation.watchPosition = (...args: unknown[]): number => {
        const allowed = ask()
        if (allowed === true) return watch.apply(geolocation, args)
        const id = --made
        if (allowed === false) refused(args[1])
        else {
          waited.set(id, undefined)
          void allowed.then((yes) => {
            if (!waited.has(id)) return
            if (yes) waited.set(id, watch.apply(geolocation, args)); else refused(args[1])
          })
        }
        return id
      }
      geolocation.clearWatch = (id: number): void => {
        const real = id < 0 ? waited.get(id) : id
        waited.delete(id)
        if (real !== undefined) clear.call(geolocation, real)
      }
    }
  }

  const permissions = navigator?.permissions as Record<string, any> | undefined
  const query = permissions?.query as ((descriptor: unknown) => Promise<unknown>) | undefined
  if (permissions !== undefined && typeof query === 'function') {
    permissions.query = async (descriptor: unknown): Promise<unknown> => {
      const name = String((descriptor as { name?: unknown } | null)?.name)
      const check = deps.handlers()?.check
      let allowed = true
      try {
        allowed = check === undefined || check(deps.contents, CHECKED[name] ?? name, String(realm.location?.origin ?? ''), { requestingUrl: String(realm.location?.href ?? '') }) !== false
      } catch (error) { deps.report(error) }
      if (allowed) return await query.call(permissions, descriptor)
      const Target = (realm.EventTarget ?? EventTarget) as typeof EventTarget
      return Object.assign(new Target(), { name, state: 'denied', onchange: null })
    }
  }
}
