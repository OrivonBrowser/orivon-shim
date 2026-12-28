// `powerMonitor`, from what a page can tell. A page is told of no sleep, so it is read off the clocks: Linux stops the
// monotonic clock while the computer sleeps and the calendar clock goes on, so a tick where the two have moved apart by
// more than 30 s is `suspend` and then `resume`. A timer the browser slows moves both and is no jump; so does setting
// the clock back, which is ignored. Idle time counts from the last pointer or key event of the tab's page, so it errs
// towards idle while the person works elsewhere, unless they allow the site to know whether they are idle: then the
// system's `IdleDetector` says, asked at the first call that follows a click. It reports only a minute without input or
// more, so below that the page's own count stands. `lock-screen`, `on-ac` and the rest of the macOS and Windows events
// never fire, as Electron's do not on Linux.

import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { EventEmitter, watchListeners } from './emitter.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { clicked, permission } from './web-ask.js'

export const TICK_MS = 5000
export const SLEEP_MS = 30_000
/** The shortest idle time `IdleDetector` reports. */
export const DETECTOR_MS = 60_000

interface Detector {
  readonly userState: string | null
  readonly screenState: string | null
  addEventListener: (type: string, listener: () => void) => void
  start: (options: { threshold: number }) => Promise<void>
}

interface DetectorClass {
  new (): Detector
  requestPermission: () => Promise<string>
}

export interface PowerRealm {
  readonly addEventListener?: (type: string, listener: () => void, options?: { passive: boolean, capture: boolean }) => void
  readonly setInterval?: (run: () => void, ms: number) => unknown
  readonly clearInterval?: (timer: unknown) => void
  readonly navigator?: object
  readonly IdleDetector?: unknown
  readonly performance?: { now: () => number }
  readonly Date?: { now: () => number }
}

export interface ElectronPowerMonitor extends EventEmitter {
  getSystemIdleTime: () => number
  getSystemIdleState: (idleThreshold: number) => 'active' | 'idle' | 'locked'
  isOnBatteryPower: () => boolean
  getCurrentThermalState: () => 'unknown'
  readonly onBatteryPower: boolean
}

const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']
const SLEEP_EVENTS: ReadonlySet<unknown> = new Set(['suspend', 'resume'])

export function createPowerMonitor (realm: PowerRealm): ElectronPowerMonitor {
  const now = (): number => (realm.Date ?? Date).now()
  const steady = (): number => (realm.performance ?? performance).now()
  let input = now()
  for (const type of INPUT) realm.addEventListener?.(type, () => { input = now() }, { passive: true, capture: true })

  let onBattery = false
  const getBattery = (realm.navigator as { getBattery?: () => Promise<{ charging: boolean, addEventListener?: (type: string, listener: () => void) => void }> } | undefined)?.getBattery
  if (getBattery !== undefined) {
    void getBattery.call(realm.navigator).then((battery) => {
      const read = (): void => { onBattery = !battery.charging }
      read()
      battery.addEventListener?.('chargingchange', read)
    }, () => { /* A page refused its battery is on mains, as far as it can tell. */ })
  }

  /** What the system says, once a detector runs: since when the person is idle, and whether the screen is locked. */
  let system: { idleFrom: number | undefined, locked: boolean } | undefined
  let started = false
  let asked = false

  const start = (Found: DetectorClass): void => {
    if (started) return
    started = true
    const detector = new Found()
    const read = (): void => {
      system = { idleFrom: detector.userState === 'idle' ? system?.idleFrom ?? now() - DETECTOR_MS : undefined, locked: detector.screenState === 'locked' }
    }
    detector.addEventListener('change', read)
    detector.start({ threshold: DETECTOR_MS }).then(read, () => { started = false })
  }

  const watchSystem = (): void => {
    const Found = realm.IdleDetector as DetectorClass | undefined
    if (Found === undefined) return
    if (!asked && clicked(realm)) {
      asked = true
      // Asked while the click still counts.
      Found.requestPermission().then((answer) => { if (answer === 'granted') start(Found) }, () => {})
    } else if (!started) {
      void permission(realm, 'idle-detection').then((status) => { if (status?.state === 'granted') start(Found) })
    }
  }

  const idleSeconds = (): number => {
    watchSystem()
    if (system?.idleFrom !== undefined) return Math.floor((now() - system.idleFrom) / 1000)
    const page = Math.max(0, Math.floor((now() - input) / 1000))
    // A person the system calls active has given it input within the minute, wherever they work.
    return system === undefined || page < DETECTOR_MS / 1000 ? page : 0
  }

  const monitor = new (class PowerMonitor extends EventEmitter {
    getSystemIdleTime (): number { return idleSeconds() }
    getSystemIdleState (idleThreshold: number): 'active' | 'idle' | 'locked' {
      if (!(idleThreshold > 0)) throw new TypeError('Invalid idle threshold, must be greater than 0')
      const idle = idleSeconds()
      if (system?.locked === true) return 'locked'
      return idle >= idleThreshold ? 'idle' : 'active'
    }

    isOnBatteryPower (): boolean { return onBattery }
    get onBatteryPower (): boolean { return onBattery }
    getCurrentThermalState (): 'unknown' { return 'unknown' }
  })()

  // The clocks are read only while somebody listens.
  let timer: unknown
  const listening = (): boolean => monitor.listenerCount('suspend') + monitor.listenerCount('resume') > 0
  const startClocks = (event: unknown): void => {
    if (!SLEEP_EVENTS.has(event) || timer !== undefined || realm.setInterval === undefined) return
    let calendar = now()
    let monotonic = steady()
    timer = realm.setInterval(() => {
      const passed = now() - calendar
      const counted = steady() - monotonic
      calendar += passed
      monotonic += counted
      if (passed - counted <= SLEEP_MS) return
      // The person was away: idle time counts from before the sleep, as the system's does until they touch it.
      monitor.emit('suspend')
      monitor.emit('resume')
    }, TICK_MS)
  }
  const stopClocks = (): void => {
    if (timer === undefined || listening()) return
    realm.clearInterval?.(timer)
    timer = undefined
  }
  watchListeners(monitor, { adding: startClocks, removed: stopClocks })

  return refusingProxy(monitor as ElectronPowerMonitor, (member) => notConsidered(`powerMonitor.${member}`), REFUSED_MEMBERS.powerMonitor ?? [])
}
