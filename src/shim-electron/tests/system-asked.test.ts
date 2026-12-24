import { describe, expect, it, vi } from 'vitest'
import { createPowerMonitor, type PowerRealm } from '../power-monitor.js'
import { createScreen, type DetailedScreen, type ScreenRealm } from '../screen.js'

type Answer = 'granted' | 'refused' | 'dismissed' | 'never'

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

/** A person at the page: whether they just clicked, and what the permission reads, `denied` while undecided. */
function person (state: 'denied' | 'granted') {
  const is = { click: false, state: state as string }
  const navigator = {
    userActivation: { get isActive () { return is.click } },
    permissions: { query: async () => ({ state: is.state }) }
  }
  return { is, navigator }
}

/** `IdleDetector` as Chromium's: a question only at a click, answered `denied` where refused or dismissed. */
function idle (start: 'denied' | 'granted', answer: Answer = 'granted') {
  const { is, navigator } = person(start)
  const made: Array<{ userState: string, screenState: string, change: () => void }> = []
  const requestPermission = vi.fn(async () => {
    if (answer === 'never') return await new Promise<string>(() => {})
    return answer === 'granted' ? 'granted' : 'denied'
  })
  class IdleDetector {
    static requestPermission = requestPermission
    userState = 'active'
    screenState = 'unlocked'
    change = (): void => {}
    constructor () { made.push(this) }
    addEventListener (_type: string, listener: () => void): void { this.change = listener }
    async start (): Promise<void> {}
  }
  const clock = { now: 1_000_000 }
  const realm = { navigator, IdleDetector, Date: { now: () => clock.now }, performance: { now: () => clock.now } } as PowerRealm
  return { is, clock, made, requestPermission, monitor: createPowerMonitor(realm) }
}

describe('powerMonitor\'s idle time, where the person allows it', () => {
  it('asks only at a call that follows a click, and then answers what the system says', async () => {
    const { is, clock, made, requestPermission, monitor } = idle('denied')
    clock.now += 600_000
    expect(monitor.getSystemIdleTime()).toBe(600)
    expect(requestPermission).not.toHaveBeenCalled()
    is.click = true
    monitor.getSystemIdleTime()
    await settle()
    // The system says the person is active, wherever they work.
    expect(monitor.getSystemIdleTime()).toBe(0)
    made[0]!.userState = 'idle'
    made[0]!.change()
    clock.now += 30_000
    expect(monitor.getSystemIdleTime()).toBe(90)
    expect(monitor.getSystemIdleState(60)).toBe('idle')
    made[0]!.screenState = 'locked'
    made[0]!.change()
    expect(monitor.getSystemIdleState(60)).toBe('locked')
    expect(made).toHaveLength(1)
  })

  it('starts with no question where the permission is already given', async () => {
    const { made, requestPermission, monitor } = idle('granted')
    monitor.getSystemIdleTime()
    await settle()
    expect(made).toHaveLength(1)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('sees a permission given after its first look', async () => {
    const { is, made, monitor } = idle('denied')
    monitor.getSystemIdleTime()
    await settle()
    is.state = 'granted'
    monitor.getSystemIdleTime()
    await settle()
    expect(made).toHaveLength(1)
  })

  it.each(['refused', 'dismissed', 'never'] as const)('counts the app\'s own input where the question is %s', async (answer) => {
    const { is, clock, made, requestPermission, monitor } = idle('denied', answer)
    is.click = true
    monitor.getSystemIdleTime()
    await settle()
    clock.now += 120_000
    expect(monitor.getSystemIdleTime()).toBe(120)
    expect(made).toHaveLength(0)
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })
})

const screenAt = (left: number, more: Partial<DetailedScreen> = {}): DetailedScreen => ({
  left, top: 0, width: 1000, height: 800, availLeft: left, availTop: 20, availWidth: 1000, availHeight: 780,
  devicePixelRatio: 1, colorDepth: 24, label: `at ${left}`, isPrimary: left === 0, isInternal: false, ...more
})

/** `getScreenDetails` as Chromium's: a refused or dismissed question rejects. */
function screens (start: 'denied' | 'granted', answer: Answer = 'granted') {
  const { is, navigator } = person(start)
  const view = new EventTarget()
  const details = Object.assign(new EventTarget(), { screens: [screenAt(0), screenAt(1000)], currentScreen: screenAt(1000) })
  const getScreenDetails = vi.fn(async () => {
    if (answer === 'never') return await new Promise<never>(() => {})
    if (answer !== 'granted') throw new DOMException('Permission denied.', 'NotAllowedError')
    return details
  })
  const realm = { navigator, getScreenDetails, screen: { width: 1000, height: 800 }, addEventListener: view.addEventListener.bind(view) }
  return { is, details, getScreenDetails, screen: createScreen(realm as unknown as ScreenRealm) }
}

describe('screen\'s displays, where the person allows them', () => {
  it('asks only at a call that follows a click, and then answers every display', async () => {
    const { is, details, getScreenDetails, screen } = screens('denied')
    expect(screen.getAllDisplays()).toHaveLength(1)
    await settle()
    expect(getScreenDetails).not.toHaveBeenCalled()
    is.click = true
    expect(screen.getAllDisplays()).toHaveLength(1)
    await settle()
    const [left, right] = screen.getAllDisplays()
    expect([left!.bounds.x, right!.bounds.x, right!.id, left!.id]).toEqual([0, 1000, 1, 2])
    expect(screen.getPrimaryDisplay().id).toBe(left!.id)
    expect(screen.getDisplayNearestPoint({ x: 1500, y: 100 }).id).toBe(right!.id)
    expect(screen.getDisplayNearestPoint({ x: -50, y: 100 }).id).toBe(left!.id)
    expect(screen.getDisplayMatching({ x: 900, y: 0, width: 400, height: 100 }).id).toBe(right!.id)

    const heard: string[] = []
    screen.on('display-added', (_event: unknown, display: { label: string }) => { heard.push(`added ${display.label}`) })
    screen.on('display-removed', (_event: unknown, display: { label: string }) => { heard.push(`removed ${display.label}`) })
    details.screens = [screenAt(0), screenAt(2000)]
    details.dispatchEvent(new Event('screenschange'))
    expect(heard).toEqual(['added at 2000', 'removed at 1000'])
  })

  it('loads with no click where the permission is already given', async () => {
    const { screen } = screens('granted')
    screen.getAllDisplays()
    await settle()
    expect(screen.getAllDisplays()).toHaveLength(2)
  })

  it('sees a permission given after its first look', async () => {
    const { is, screen } = screens('denied')
    screen.getAllDisplays()
    await settle()
    is.state = 'granted'
    screen.getAllDisplays()
    await settle()
    expect(screen.getAllDisplays()).toHaveLength(2)
  })

  it.each(['refused', 'dismissed', 'never'] as const)('stays at one display where the question is %s', async (answer) => {
    const { is, getScreenDetails, screen } = screens('denied', answer)
    is.click = true
    screen.getAllDisplays()
    await settle()
    expect(screen.getAllDisplays()).toHaveLength(1)
    expect(getScreenDetails).toHaveBeenCalledTimes(1)
  })
})
