import { describe, expect, it, vi } from 'vitest'
import { createNotification, type NotificationDeps, type WebNotificationClass } from '../notification.js'

/** The browser's `Notification` as Chromium's behaves: the question is answered, dismissed (`default`) or never. */
function browser (start: 'default' | 'granted' | 'denied', answer: 'granted' | 'denied' | 'default' | 'never' = 'granted') {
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

function setup (Web: WebNotificationClass | undefined) {
  const focus = vi.fn()
  const report = vi.fn()
  // No document: a card that is called for draws nothing here, and `show` says so by not firing.
  const Notification = createNotification({
    realm: { Notification: Web, focus } as unknown as NotificationDeps['realm'],
    theme: () => ({ shouldUseDarkColors: false }) as never,
    task: (run) => { run() },
    report
  })
  return { Notification, focus, report }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('Notification through the browser', () => {
  it('asks once, shows when the answer comes, and hands over what the app gave', async () => {
    const { Web, made, requestPermission } = browser('default', 'granted')
    const { Notification } = setup(Web)
    const first = new Notification({ title: 'T', body: 'B', silent: true, id: 'a', icon: 'data:image/png;base64,abcd', timeoutType: 'never' })
    const second = new Notification({ title: 'U' })
    first.show()
    second.show()
    expect(made).toHaveLength(0)
    await settle()
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(made.map((each) => each.title)).toEqual(['T', 'U'])
    expect(made[0]!.options).toEqual({ body: 'B', silent: true, tag: 'a', icon: 'data:image/png;base64,abcd', requireInteraction: true })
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

  it('shows nothing for a notification closed before the answer, and nothing while the question is open', async () => {
    const answered = browser('default', 'granted')
    const note = new (setup(answered.Web).Notification)()
    note.show()
    note.close()
    await settle()
    expect(answered.made).toHaveLength(0)

    const open = browser('default', 'never')
    new (setup(open.Web).Notification)().show()
    await settle()
    expect(open.made).toHaveLength(0)
  })
})
