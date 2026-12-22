// `session.serviceWorkers` over a `navigator.serviceWorker` that says what a page is told of its workers.

import { describe, expect, it } from 'vitest'
import { createSession } from '../session.js'
import { createServiceWorkerWatch } from '../session-service-workers.js'

class Worker extends EventTarget {
  state = 'activated'
  constructor (readonly scriptURL: string) { super() }
  to (state: string): void {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

class Registration extends EventTarget {
  installing: Worker | null = null
  waiting: Worker | null = null
  constructor (readonly scope: string, public active: Worker | null) { super() }
}

function setUp (...existing: Registration[]) {
  const all = [...existing]
  const container = {
    getRegistrations: async () => all,
    register: async (script: string) => {
      const registration = new Registration('https://app.example/new/', new Worker(`https://app.example${script}`))
      all.push(registration)
      return registration
    }
  }
  const watch = createServiceWorkerWatch({ container: () => container as unknown as ServiceWorkerContainer, report: (error) => { throw error } })
  const session = createSession({ userAgent: () => '', fetchOf: () => async () => null, protocol: () => ({}), serviceWorkers: () => watch })
  return { container, workers: (session.defaultSession as any).serviceWorkers }
}

const settled = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)) }

describe('session.serviceWorkers', () => {
  it('lists the site\'s workers and hands out one ServiceWorkerMain for each', async () => {
    const { workers } = setUp(new Registration('https://app.example/', new Worker('https://app.example/sw.js')))
    await settled()
    expect(workers.getAllRunning()).toEqual({ 0: { scriptUrl: 'https://app.example/sw.js', scope: 'https://app.example/', renderProcessId: 1 } })
    expect(workers.getInfoFromVersionID(0).scope).toBe('https://app.example/')
    const main = workers.getWorkerFromVersionID(0)
    expect(workers.getWorkerFromVersionID(0)).toBe(main)
    expect([main.versionId, main.scope, main.scriptURL, main.isDestroyed()]).toEqual([0, 'https://app.example/', 'https://app.example/sw.js', false])
    expect(await workers.startWorkerForScope('https://app.example/')).toBe(main)
    main.startTask().end()
    main.send('hello', { a: 1 })
    expect(() => main.send('no', () => {})).toThrow('Failed to serialize arguments')
  })

  it('refuses what it does not know with Electron\'s words', async () => {
    const { workers } = setUp()
    await settled()
    expect(workers.getAllRunning()).toEqual({})
    expect(() => workers.getInfoFromVersionID(9)).toThrow('Could not find service worker with that version_id')
    expect(workers.getWorkerFromVersionID(9)).toBeUndefined()
    await expect(workers.startWorkerForScope('https://app.example/')).rejects.toThrow('Failed to start service worker.')
  })

  it('says when a page registers and when a worker turns redundant', async () => {
    const { container, workers } = setUp()
    const heard: unknown[] = []
    workers.on('registration-completed', (_event: unknown, details: unknown) => heard.push(details))
    workers.on('running-status-changed', (details: { versionId: number, runningStatus: string }) => heard.push(`${details.versionId} ${details.runningStatus}`))
    const registration = await container.register('/w.js')
    expect(heard).toEqual(['0 starting', '0 running', { scope: 'https://app.example/new/' }])
    const main = workers.getWorkerFromVersionID(0)
    registration.installing = new Worker('https://app.example/w.js')
    registration.installing.state = 'installing'
    registration.dispatchEvent(new Event('updatefound'))
    expect(Object.keys(workers.getAllRunning())).toEqual(['0', '1'])
    heard.length = 0
    registration.active!.to('redundant')
    expect(heard).toEqual(['0 stopping', '0 stopped'])
    expect([main.isDestroyed(), main.scope, main.scriptURL]).toEqual([true, '', ''])
    expect(workers.getWorkerFromVersionID(0)).toBeUndefined()
    expect(() => main.startTask()).toThrow('ServiceWorkerMain is destroyed')
  })
})
