// `powerMonitor`, from what a page can tell. A page is told of no sleep, so it is read off the clocks: Linux stops the
// monotonic clock while the computer sleeps and the calendar clock goes on, so a tick where the two have moved apart by
// more than 30 s is `suspend` and then `resume`. A timer the browser slows moves both and is no jump; so does setting
// the clock back, which is ignored. Idle time counts from the last pointer or key event of the tab's page, so it errs
// towards idle while the person works elsewhere. `lock-screen`, `on-ac` and the rest of the macOS and Windows events
// never fire, as Electron's do not on Linux.

import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { EventEmitter } from './emitter.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

export const TICK_MS = 5000
export const SLEEP_MS = 30_000

export interface PowerRealm {
  readonly addEventListener?: (type: string, listener: () => void, options?: { passive: boolean, capture: boolean }) => void
  readonly setInterval?: (run: () => void, ms: number) => unknown
  readonly clearInterval?: (timer: unknown) => void
  readonly navigator?: object
  readonly performance?: { now: () => number }
  readonly Date?: { now: () => number }
}

export interface ElectronPowerMonitor extends EventEmitter {
  getSystemIdleTime: () => number
  getSystemIdleState: (idleThreshold: number) => 'active' | 'idle'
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

  const idleSeconds = (): number => Math.max(0, Math.floor((now() - input) / 1000))

  const monitor = new (class PowerMonitor extends EventEmitter {
    getSystemIdleTime (): number { return idleSeconds() }
    getSystemIdleState (idleThreshold: number): 'active' | 'idle' {
      if (!(idleThreshold > 0)) throw new TypeError('Invalid idle threshold, must be greater than 0')
      return idleSeconds() >= idleThreshold ? 'idle' : 'active'
    }

    isOnBatteryPower (): boolean { return onBattery }
    get onBatteryPower (): boolean { return onBattery }
    getCurrentThermalState (): 'unknown' { return 'unknown' }
  })()

  // The clocks are read only while somebody listens.
  let timer: unknown
  const listening = (): boolean => monitor.listenerCount('suspend') + monitor.listenerCount('resume') > 0
  monitor.on('newListener', (event: unknown) => {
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
  })
  monitor.on('removeListener', () => {
    if (timer === undefined || listening()) return
    realm.clearInterval?.(timer)
    timer = undefined
  })

  return refusingProxy(monitor as ElectronPowerMonitor, (member) => notConsidered(`powerMonitor.${member}`), REFUSED_MEMBERS.powerMonitor ?? [])
}
