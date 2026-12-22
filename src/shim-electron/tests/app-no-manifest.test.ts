// A page whose origin has no manifest still gets `ready`, with the defaults, and reports nothing.

import { describe, expect, it } from 'vitest'
import { pageOrivon, realPage } from './support/real-page.js'

const without = (message: string): ReturnType<typeof pageOrivon> => {
  const orivon = pageOrivon()
  return { ...orivon, app: { ...orivon.app, manifest: async () => { throw new Error(message) } } }
}

describe('app in a page with no manifest', () => {
  it('gets ready, named after the host, at version 0.0.0', async () => {
    const { electron, reported } = realPage({ orivon: without('no manifest registered for this origin'), location: { host: 'plain.example' } as Location })
    const app = electron.app as unknown as { whenReady: () => Promise<void>, getName: () => string, getVersion: () => string }
    await app.whenReady()
    expect([app.getName(), app.getVersion(), reported]).toEqual(['plain.example', '0.0.0', []])
  })

  it('reports any other failure to read the manifest', async () => {
    const { reported } = realPage({ orivon: without('the broker went away') })
    await expect.poll(() => reported.length).toBe(1)
  })
})
