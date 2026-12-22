// `app`'s `session-created` fires for the default session as the app gets ready, and for each partition as it is made.

import { describe, expect, it } from 'vitest'
import { realPage } from './support/real-page.js'

describe('session-created', () => {
  it('hears the default session and each new partition', async () => {
    const { electron, reported } = realPage()
    const app = electron.app as unknown as { on: (event: string, run: (session: unknown) => void) => void, whenReady: () => Promise<void> }
    const session = electron.session as unknown as { defaultSession: unknown, fromPartition: (name: string) => unknown }
    const heard: unknown[] = []
    app.on('session-created', (made) => { heard.push(made) })
    await app.whenReady()
    const one = session.fromPartition('persist:one')
    session.fromPartition('persist:one')
    expect([heard, reported]).toEqual([[session.defaultSession, one], []])
  })
})
