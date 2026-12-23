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
  it.each([['denied', 'denied'], ['default', 'denied'], ['default', 'default']])('is one where the permission is %s and answered %s', async (permission, answer) => {
    const { Notification, drawn, made } = setup(permission, answer)
    new Notification().show()
    await settle()
    expect(drawn).toHaveBeenCalledTimes(1)
    expect(made).not.toHaveBeenCalled()
  })

  it('is one, with no question, for what only a card can do', () => {
    const { Notification, drawn, made } = setup('granted')
    new Notification({ actions: [{ type: 'button', text: 'Yes' }] }).show()
    new Notification({ hasReply: true }).show()
    expect(drawn).toHaveBeenCalledTimes(2)
    expect(made).not.toHaveBeenCalled()
  })

  it('is never drawn beside the browser\'s own', () => {
    const { Notification, drawn, made } = setup('granted')
    new Notification().show()
    expect(made).toHaveBeenCalledTimes(1)
    expect(drawn).not.toHaveBeenCalled()
  })
})
