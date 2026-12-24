import { describe, expect, it, vi } from 'vitest'
import { createNotification, type NotificationDeps, type WebNotificationClass } from '../notification.js'

/**
 * The browser's `Notification` as Orivon's behaves: the permission reads `denied` until the person allows, and the
 * question is answered, dismissed (`default`) or never.
 */
function browser (start: 'granted' | 'denied', answer: 'granted' | 'denied' | 'default' | 'never' = 'granted') {
  const made: FakeNative[] = []
  const state = { permission: start as string }
  const requestPermission = vi.fn(async () => {
    if (answer === 'never') return await new Promise<string>(() => {})
    await null
    state.permission = answer
    return answer
  })
  class FakeNative {
    static get permission (): string { return state.permission }
    static requestPermission = requestPermission
    onshow: (() => void) | null = null
    onclick: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    closed = false
    constructor (readonly title: string, readonly options: Record<string, unknown>) { made.push(this) }
    close (): void {
      this.closed = true
      this.onclose?.()
    }
  }
  return { Web: FakeNative as unknown as WebNotificationClass, made, state, requestPermission }
}

/** A page whose `document` is asked for only when a card is drawn: asking for it is the card. */
function setup (Web: WebNotificationClass | undefined) {
  const focus = vi.fn()
  const report = vi.fn()
  const drawn = vi.fn()
  const Notification = createNotification({
    realm: { Notification: Web, focus, get document () { drawn(); return undefined } } as unknown as NotificationDeps['realm'],
    theme: () => ({ shouldUseDarkColors: false }) as never,
    task: (run) => { run() },
    report
  })
  return { Notification, focus, report, drawn }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('Notification through the browser', () => {
  it('draws cards while the question is open, and is the browser\'s from the answer on', async () => {
    let allow: () => void = () => {}
    const { Web, made, state, requestPermission } = browser('denied')
    requestPermission.mockImplementation(async () => await new Promise<'granted'>((resolve) => {
      allow = () => {
        state.permission = 'granted'
        resolve('granted')
      }
    }))
    const { Notification, drawn } = setup(Web)
    for (const title of ['1', '2', '3']) new Notification({ title }).show()
    expect(drawn).toHaveBeenCalledTimes(3)
    expect(requestPermission).toHaveBeenCalledTimes(1)
    allow()
    await settle()
    expect(made).toHaveLength(0)
    new Notification({ title: '4', body: 'B', silent: true, id: 'a', icon: 'data:image/png;base64,abcd', timeoutType: 'never' }).show()
    expect(made.map((each) => each.title)).toEqual(['4'])
    expect(made[0]!.options).toEqual({ body: 'B', silent: true, tag: 'a', icon: 'data:image/png;base64,abcd', requireInteraction: true })
    expect(drawn).toHaveBeenCalledTimes(3)
  })

  it('emits show, click with the tab focused, and close only when the person closed it', async () => {
    const { Web, made } = browser('granted')
    const { Notification, focus } = setup(Web)
    const note = new Notification({ title: 'T' })
    const heard: string[] = []
    for (const name of ['show', 'click', 'close', 'failed']) note.on(name, () => { heard.push(name) })
    note.show()
    made[0]!.onshow?.()
    made[0]!.onclick?.()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(made[0]!.closed).toBe(true)
    note.show()
    made[1]!.close()
    note.show()
    note.close()
    expect(made[2]!.closed).toBe(true)
    note.show()
    made[3]!.onerror?.()
    expect(heard).toEqual(['show', 'click', 'close', 'failed'])
  })

  it('replaces what it showed before, saying nothing of it', () => {
    const { Web, made } = browser('granted')
    const { Notification } = setup(Web)
    const note = new Notification()
    const close = vi.fn()
    note.on('close', close)
    note.show()
    note.show()
    expect(made[0]!.closed).toBe(true)
    expect(close).not.toHaveBeenCalled()
  })
})
