import { describe, expect, it, vi } from 'vitest'
import { createNotification, type NotificationDeps } from '../notification.js'

/** A page whose `document` is asked for only when a card is drawn: asking for it is the card. */
function setup (permission: string, answer = permission) {
  const drawn = vi.fn()
  const state = { permission }
  const made = vi.fn()
  class Web {
    static get permission (): string { return state.permission }
    static async requestPermission (): Promise<string> { state.permission = answer; return answer }
    constructor () { made() }
    close (): void {}
  }
  const realm = { Notification: Web, get document () { drawn(); return undefined } } as unknown as NotificationDeps['realm']
  const Notification = createNotification({ realm, theme: () => ({}) as never, task: (run) => { run() }, report: vi.fn() })
  return { Notification, drawn, made }
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('Notification as a card', () => {
  it.each(['granted', 'denied', 'default'])('is one where the permission reads denied and the question is answered %s', async (answer) => {
    const { Notification, drawn, made } = setup('denied', answer)
    new Notification().show()
    await settle()
    expect(drawn).toHaveBeenCalledTimes(1)
    expect(made).not.toHaveBeenCalled()
  })

  it('is one, with no question, for what only a card can do', () => {
    const { Notification, drawn, made } = setup('granted')
    new Notification({ actions: [{ type: 'button', text: 'Yes' }] }).show()
    new Notification({ hasReply: true }).show()
    // Each looks at the document twice: whether the page is in sight, and to draw.
    expect(drawn).toHaveBeenCalledTimes(4)
    expect(made).not.toHaveBeenCalled()
  })

  it('is never drawn beside the browser\'s own', () => {
    const { Notification, drawn, made } = setup('granted')
    new Notification().show()
    expect(made).toHaveBeenCalledTimes(1)
    expect(drawn).not.toHaveBeenCalled()
  })
})
