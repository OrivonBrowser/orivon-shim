import { afterEach, describe, expect, it, vi } from 'vitest'
import { badgeCountOf, cannotSeeDevTools, openDevTools, setBadge, setProgressBar } from '../tab-marks.js'

afterEach(() => { vi.restoreAllMocks() })

/** A page of a browser that offers an app its tab's marks, or with `offered: false` one that offers none. */
function page ({ offered = true, click = true, opened = true } = {}) {
  const app = { setProgress: vi.fn(async () => {}), openDevTools: vi.fn(async () => opened) }
  const navigator = { userActivation: { isActive: click }, setAppBadge: vi.fn(async () => {}), clearAppBadge: vi.fn(async () => {}) }
  return { realm: { navigator, orivon: { app: offered ? app : {} } }, app, navigator }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('the badge', () => {
  it('puts a count on it and takes it away for 0', () => {
    const { realm, navigator } = page()
    expect(setBadge(realm, badgeCountOf(3.7))).toBe(true)
    expect(setBadge(realm, badgeCountOf(undefined))).toBe(true)
    expect(navigator.setAppBadge).toHaveBeenCalledWith(3)
    expect(navigator.clearAppBadge).toHaveBeenCalledTimes(1)
    expect(() => badgeCountOf('3')).toThrow(TypeError)
  })

  it('answers false where the browser shows an app none', () => {
    const { realm, navigator } = page({ offered: false })
    expect(setBadge(realm, 2)).toBe(false)
    expect(navigator.setAppBadge).not.toHaveBeenCalled()
  })
})

describe('the progress of the tab', () => {
  it('takes Electron\'s values and modes', () => {
    const { realm, app } = page()
    for (const [progress, options] of [[0.5], [-1], [2], [0.2, { mode: 'indeterminate' }], [0.2, { mode: 'none' }], [1, { mode: 'error' }]] as const) {
      setProgressBar(realm, progress, options)
    }
    expect(app.setProgress.mock.calls.map((call) => (call as unknown[])[0])).toEqual([0.5, null, 'busy', 'busy', null, 1])
    expect(() => { setProgressBar(realm, 'half') }).toThrow(TypeError)
    expect(() => { setProgressBar(page({ offered: false }).realm, 0.5) }).not.toThrow()
  })
})

describe('the developer tools', () => {
  it('open at a click', () => {
    const { realm, app } = page()
    openDevTools(realm, 'openDevTools')
    expect(app.openDevTools).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['there is no click', { click: false }],
    ['the browser offers it to no app', { offered: false }],
    ['the browser answers that it opened nothing', { opened: false }]
  ])('say why once where %s', async (_name, options) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { realm, app } = page(options)
    openDevTools(realm, 'openDevTools')
    await settle()
    openDevTools(realm, 'openDevTools')
    await settle()
    expect(warn).toHaveBeenCalledTimes(1)
    if (!('opened' in options)) expect(app.openDevTools).not.toHaveBeenCalled()
  })

  it('say once that an app cannot close or see them', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { realm } = page()
    cannotSeeDevTools(realm, 'closeDevTools')
    cannotSeeDevTools(realm, 'closeDevTools')
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
