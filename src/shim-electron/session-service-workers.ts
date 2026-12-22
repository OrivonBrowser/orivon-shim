// `session.serviceWorkers`: Electron's view from main of the service workers that are running, read off
// `navigator.serviceWorker` of the app's pages. A page is told each registration of the site and the state of its
// workers, and nothing of the worker's process: a worker counts as running from the moment it is seen until it is
// redundant, idle or not, and each is given a version id of this run. Service workers are not split by session.

import { EventEmitter } from './emitter.js'

const FAILED = 'Failed to start service worker.'
const unknown = (): Error => new Error('Could not find service worker with that version_id')

export interface ServiceWorkerWatchDeps {
  /** The tab's `navigator.serviceWorker`, or `undefined` where the page has none. */
  readonly container: () => ServiceWorkerContainer | undefined
  /** The process id the site's workers are said to run in. */
  readonly processId?: (() => number) | undefined
  readonly report: (error: unknown) => void
}

export interface ServiceWorkerWatch {
  /** Hears the `register` calls of a page's `navigator.serviceWorker`. */
  follow: (container: ServiceWorkerContainer | undefined) => void
  /** A session's `serviceWorkers`. */
  create: () => EventEmitter
}

interface Version {
  readonly id: number
  readonly worker: ServiceWorker
  readonly scope: string
  readonly scriptURL: string
  main?: unknown
}

export function createServiceWorkerWatch (deps: ServiceWorkerWatchDeps): ServiceWorkerWatch {
  const emitters = new Set<EventEmitter>()
  const versions = new Map<number, Version>()
  const seen = new WeakMap<ServiceWorker, Version>()
  const registrations = new WeakSet<ServiceWorkerRegistration>()
  const followed = new WeakSet<object>()
  let next = 0

  const emit = (name: string, ...args: unknown[]): void => {
    for (const emitter of emitters) {
      try { emitter.emit(name, ...args) } catch (error) { deps.report(error) }
    }
  }
  const status = (version: Version, runningStatus: string): void => { emit('running-status-changed', { versionId: version.id, runningStatus }) }
  const gone = (version: Version): boolean => version.worker.state === 'redundant'
  const processId = (): number => deps.processId?.() ?? 1

  const meet = (worker: ServiceWorker | null | undefined, scope: string): Version | undefined => {
    if (worker === null || worker === undefined) return undefined
    const known = seen.get(worker)
    if (known !== undefined) return known
    if (worker.state === 'redundant') return undefined
    const version: Version = { id: next++, worker, scope, scriptURL: worker.scriptURL }
    seen.set(worker, version)
    versions.set(version.id, version)
    status(version, 'starting')
    status(version, 'running')
    const changed = (): void => {
      if (!gone(version)) return
      worker.removeEventListener('statechange', changed)
      status(version, 'stopping')
      status(version, 'stopped')
      versions.delete(version.id)
    }
    worker.addEventListener('statechange', changed)
    return version
  }

  const watch = (registration: ServiceWorkerRegistration): void => {
    const all = (): void => {
      for (const worker of [registration.active, registration.waiting, registration.installing]) meet(worker, registration.scope)
    }
    if (!registrations.has(registration)) {
      registrations.add(registration)
      registration.addEventListener('updatefound', all)
    }
    all()
  }

  /** Every registration of the site, the ones an earlier visit or another page made among them. */
  const scan = async (): Promise<readonly ServiceWorkerRegistration[]> => {
    const found = await deps.container()?.getRegistrations?.() ?? []
    for (const registration of found) watch(registration)
    return found
  }
  const rescan = (): void => { void scan().catch(deps.report) }

  const follow = (container: ServiceWorkerContainer | undefined): void => {
    const own = container?.register
    if (container === undefined || typeof own !== 'function' || followed.has(container)) return
    followed.add(container)
    container.register = async function register (this: ServiceWorkerContainer, ...args: Parameters<ServiceWorkerContainer['register']>) {
      const registration = await own.apply(this, args)
      watch(registration)
      emit('registration-completed', { defaultPrevented: false, preventDefault () {} }, { scope: registration.scope })
      return registration
    }
  }

  const mainOf = (version: Version): unknown => {
    version.main ??= createServiceWorkerMain(version, gone)
    return version.main
  }

  const info = (version: Version): { scriptUrl: string, scope: string, renderProcessId: number } =>
    ({ scriptUrl: version.scriptURL, scope: version.scope, renderProcessId: processId() })

  const running = (versionId: number): Version => {
    const version = versions.get(versionId)
    if (version === undefined || gone(version)) throw unknown()
    return version
  }

  return {
    follow,
    create () {
      follow(deps.container())
      rescan()
      const emitter: EventEmitter = Object.assign(new EventEmitter(), {
        getAllRunning: (): Record<number, ReturnType<typeof info>> => {
          rescan()
          return Object.fromEntries([...versions.values()].filter((version) => !gone(version)).map((version) => [version.id, info(version)]))
        },
        getInfoFromVersionID: (versionId: number) => info(running(versionId)),
        getFromVersionID: (versionId: number) => info(running(versionId)),
        getWorkerFromVersionID: (versionId: number): unknown => {
          const version = versions.get(versionId)
          return version === undefined || gone(version) ? undefined : mainOf(version)
        },
        startWorkerForScope: async (scope: string): Promise<unknown> => {
          const registration = (await scan()).find((each) => each.scope === String(scope))
          const version = registration === undefined ? undefined : meet(registration.active ?? registration.waiting ?? registration.installing, registration.scope)
          if (version === undefined) throw new Error(FAILED)
          return mainOf(version)
        }
      })
      emitters.add(emitter)
      return emitter
    }
  }
}

/** `ServiceWorkerMain`: what main holds of one version of a worker. */
function createServiceWorkerMain (version: Version, gone: (version: Version) => boolean): unknown {
  const handlers = new Map<string, unknown>()
  const handle = (channel: string, listener: unknown): void => {
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    handlers.set(channel, listener)
  }
  // Only a service worker's preload script could reach these, and a tab runs none.
  const ipc = Object.assign(new EventEmitter(), {
    handle,
    handleOnce: handle,
    removeHandler: (channel: string): void => { handlers.delete(channel) }
  })
  const alive = (): void => { if (gone(version)) throw new TypeError('ServiceWorkerMain is destroyed') }
  return {
    ipc,
    get versionId (): number { return version.id },
    get scope (): string { return gone(version) ? '' : version.scope },
    get scriptURL (): string { return gone(version) ? '' : version.scriptURL },
    isDestroyed: (): boolean => gone(version),
    /** Heard by `ipcRenderer` in the worker's preload script; with none, Electron too delivers it to nobody. */
    send: (_channel: string, ...args: unknown[]): void => {
      try { structuredClone(args) } catch { throw new Error('Failed to serialize arguments') }
    },
    startTask: (): { end: () => void } => {
      alive()
      return { end: () => {} }
    }
  }
}
