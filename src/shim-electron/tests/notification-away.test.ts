import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from '../emitter.js'
import { CARD_MS, createNotification, type NotificationDeps } from '../notification.js'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

interface Native { title: string, options: Record<string, unknown>, closed: boolean, onshow: (() => void) | null, onclick: (() => void) | null, onclose: (() => void) | null }

/** A page the site may notify from, with a document for the cards. `state` says whether the person is looking. */
function setup (permission = 'granted') {
  const window = new Window({ url: 'http://site.test/' }) as any
  const state = { focused: false, hidden: false }
  const page = window.document
  Object.defineProperty(page, 'hasFocus', { configurable: true, writable: true, value: () => state.focused })
  Object.defineProperty(page, 'visibilityState', { configurable: true, enumerable: true, get: () => state.hidden ? 'hidden' : 'visible' })
  const made: Native[] = []
  class Web {
    static permission = permission
    static async requestPermission (): Promise<string> { return permission }
    onshow = null
    onclick = null
    onclose = null
    onerror = null
    closed = false
    constructor (readonly title: string, readonly options: Record<string, unknown>) { made.push(this) }
    close (): void { this.closed = true }
  }
  const focus = vi.fn()
  window.Notification = Web
  window.focus = focus
  const attach = vi.spyOn(window.HTMLElement.prototype, 'attachShadow')
  const Notification = createNotification({ realm: window as NotificationDeps['realm'], theme: () => Object.assign(new EventEmitter(), { shouldUseDarkColors: false }), task: (run) => { run() }, report: (error) => { throw error } })
  const cards = (): any[] => Array.from((attach.mock.results[0]?.value as any)?.querySelectorAll('.card') ?? [])
  const shown = (options: object = {}) => {
    const note = new Notification({ title: 'T', body: 'B', actions: [{ type: 'button', text: 'Yes' }], ...options })
    const events: string[] = []
    for (const name of ['show', 'click', 'close', 'action', 'failed']) note.on(name, () => { events.push(name) })
    note.show()
    return { note, events }
  }
  return { window, state, made, focus, cards, shown }
}

describe('a card while the person is away', () => {
  it('has the browser\'s own beside it, with no buttons, and says show once', () => {
    const { made, cards, shown } = setup()
    const { events } = shown()
    made[0]!.onshow?.()
    expect(made.map((each) => [each.title, each.options.body, each.options.requireInteraction, 'actions' in each.options])).toEqual([['T', 'B', true, false]])
    expect(cards()).toHaveLength(1)
    expect(events).toEqual(['show'])
  })

  it('is one notification: a click on the browser\'s own brings the tab forward and takes both', () => {
    const { made, focus, cards, shown } = setup()
    const { events } = shown()
    made[0]!.onclick?.()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(made[0]!.closed).toBe(true)
    expect(cards()).toHaveLength(0)
    expect(events).toEqual(['show', 'click'])
  })

  it('goes with the browser\'s own where the person closed that', () => {
    const { made, cards, shown } = setup()
    const { events } = shown()
    made[0]!.onclose?.()
    expect(cards()).toHaveLength(0)
    expect(events).toEqual(['show', 'close'])
  })

  it('takes the browser\'s own when its button is pressed, and close() takes both', () => {
    const { made, cards, shown } = setup()
    const pressed = shown()
    cards()[0].querySelector('.row button').click()
    expect(made[0]!.closed).toBe(true)
    expect(pressed.events).toEqual(['show', 'action'])
    const closed = shown()
    closed.note.close()
    expect([made[1]!.closed, cards().length, closed.events]).toEqual([true, 0, ['show']])
  })

  it('waits for the person\'s return before its time runs out', () => {
    vi.useFakeTimers()
    const { window, state, made, cards, shown } = setup()
    const { events } = shown()
    vi.advanceTimersByTime(CARD_MS * 3)
    expect(cards()).toHaveLength(1)
    state.focused = true
    window.dispatchEvent(new window.Event('focus'))
    vi.advanceTimersByTime(CARD_MS)
    expect([cards().length, made[0]!.closed, events]).toEqual([0, true, ['show', 'close']])
  })

  it('is alone where the page is in sight, or the site may not notify', () => {
    const seen = setup()
    seen.state.focused = true
    seen.shown()
    expect([seen.made.length, seen.cards().length]).toEqual([0, 1])
    const refused = setup('denied')
    refused.shown()
    expect([refused.made.length, refused.cards().length]).toEqual([0, 1])
    const hidden = setup()
    hidden.state.focused = true
    hidden.state.hidden = true
    hidden.shown()
    expect(hidden.made).toHaveLength(1)
  })
})
