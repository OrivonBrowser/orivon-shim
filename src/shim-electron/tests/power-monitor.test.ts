// `powerMonitor` from the clocks, the page's input and its battery.

import { describe, expect, it } from 'vitest'
import facts from '../../../scripts/data/electron-facts.json'
import { createPowerMonitor, SLEEP_MS, TICK_MS, type PowerRealm } from '../power-monitor.js'

function machine (battery?: { charging: boolean, addEventListener: (type: string, listener: () => void) => void }) {
  let calendar = 1_000_000
  let monotonic = 0
  let tick: (() => void) | undefined
  const input = new Map<string, () => void>()
  const realm: PowerRealm = {
    Date: { now: () => calendar },
    performance: { now: () => monotonic },
    addEventListener: (type, listener) => { input.set(type, listener) },
    setInterval: (run) => { tick = run; return 1 },
    clearInterval: () => { tick = undefined },
    navigator: battery === undefined ? {} : { getBattery: async () => battery }
  }
  return {
    realm,
    /** `calendarMs` passes on the calendar clock, `steadyMs` on the monotonic one, then a tick runs. */
    pass: (calendarMs: number, steadyMs = calendarMs) => { calendar += calendarMs; monotonic += steadyMs; tick?.() },
    touch: () => { input.get('keydown')?.() },
    ticking: () => tick !== undefined
  }
}

describe('powerMonitor', () => {
  it('a calendar clock that jumps past the monotonic one is a sleep: suspend, then resume', () => {
    const page = machine()
    const monitor = createPowerMonitor(page.realm)
    const seen: string[] = []
    expect(page.ticking()).toBe(false)
    const suspend = (): void => { seen.push('suspend') }
    monitor.on('suspend', suspend)
    monitor.on('resume', () => { seen.push('resume') })
    page.pass(TICK_MS)
    page.pass(90_000) // a tab whose timers the browser slows: both clocks move
    page.pass(-3_600_000, TICK_MS) // the clock set back
    expect(seen).toEqual([])
    page.pass(SLEEP_MS + TICK_MS + 1, TICK_MS)
    expect(seen).toEqual(['suspend', 'resume'])
    monitor.removeAllListeners()
    expect(page.ticking()).toBe(false)
  })

  it('still tells a sleep to a listener added after removeAllListeners, and stops the clocks when the last leaves', () => {
    const page = machine()
    const monitor = createPowerMonitor(page.realm)
    monitor.removeAllListeners()
    const seen: string[] = []
    monitor.on('suspend', () => { seen.push('suspend') })
    page.pass(SLEEP_MS + TICK_MS + 1, TICK_MS)
    expect(seen).toEqual(['suspend'])
    monitor.removeAllListeners()
    expect(page.ticking()).toBe(false)
  })

  it('idle time counts from the last input, and a threshold of 0 throws Electron\'s error', () => {
    const page = machine()
    const monitor = createPowerMonitor(page.realm)
    page.pass(61_500)
    expect([monitor.getSystemIdleTime(), monitor.getSystemIdleState(60), monitor.getSystemIdleState(3600)]).toEqual([61, 'idle', facts.facts.system.idle.state])
    page.touch()
    expect(monitor.getSystemIdleTime()).toBe(0)
    expect(() => monitor.getSystemIdleState(0)).toThrow(facts.facts.system.idle.zero.threw)
    expect(monitor.getCurrentThermalState()).toBe(facts.facts.system.idle.thermal.value)
  })

  it('isOnBatteryPower follows the page\'s battery', async () => {
    let changed = (): void => {}
    const battery = { charging: false, addEventListener: (_type: string, listener: () => void) => { changed = listener } }
    const monitor = createPowerMonitor(machine(battery).realm)
    await Promise.resolve()
    await Promise.resolve()
    expect([monitor.isOnBatteryPower(), monitor.onBatteryPower]).toEqual([true, true])
    battery.charging = true
    changed()
    expect(monitor.isOnBatteryPower()).toBe(false)
    expect(createPowerMonitor({}).isOnBatteryPower()).toBe(false)
  })
})
