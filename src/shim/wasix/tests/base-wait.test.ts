// The one primitive a call waits with: no change is lost between the check and the subscription, a signal and the end
// stop it, and it lets go of every source when it settles.

import { describe, expect, it } from 'vitest'
import { Gone, waitFor, type Waiter } from '../kernel/call.js'
import { Changes } from '../kernel/changes.js'
import { E } from '../kernel/errno.js'

function thread (signalled = false): Waiter {
  return { ended: false, waits: new Set(), channel: { hasFlag: () => signalled } }
}

class Source extends Changes {
  listeners = 0
  override onChange (listener: () => void): () => void {
    this.listeners++
    const off = super.onChange(listener)
    return () => { this.listeners--; off() }
  }
}

describe('waitFor', () => {
  it('answers a change made after it subscribed, even one made by the check itself', async () => {
    const source = new Source()
    let asked = 0
    const value = await waitFor(thread(), [source], () => {
      asked++
      if (asked === 1) { source.changed(); return undefined }
      return 'seen'
    })
    expect(value).toBe('seen')
    expect(source.listeners).toBe(0)
  })

  it('gives up when the time is up', async () => {
    expect(await waitFor(thread(), [], () => undefined, { until: performance.now() + 10 })).toBeUndefined()
  })

  it('asks once without waiting', async () => {
    expect(await waitFor(thread(), [], () => undefined, { once: true })).toBeUndefined()
  })

  it('fails with EINTR when a signal is pending or arrives', async () => {
    await expect(waitFor(thread(true), [], () => undefined)).rejects.toMatchObject({ errno: E.INTR })
    const waiter = thread()
    const source = new Source()
    const waiting = waitFor(waiter, [source], () => undefined)
    for (const abort of [...waiter.waits]) abort(new Gone())
    await expect(waiting).rejects.toBeInstanceOf(Gone)
    expect(source.listeners).toBe(0)
  })

  it('does not begin for a thread that has ended', async () => {
    await expect(waitFor({ ...thread(), ended: true }, [], () => 1)).rejects.toBeInstanceOf(Gone)
  })
})
