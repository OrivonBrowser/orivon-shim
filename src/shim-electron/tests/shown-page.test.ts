// The origins a `web.embed` grant lists, as `webContents.loadURL` reads them (`shown-page.ts`).

import { describe, expect, it } from 'vitest'
import type { Orivon } from '../../contracts/capability-api.js'
import { refuseUnlisted } from '../shown-page.js'

const granted = (origin: string): Orivon => ({ app: { manifest: async () => ({ capabilities: { web: { embed: { origins: [origin] } } } }) } }) as unknown as Orivon

describe('a pattern of localhost names', () => {
  it('reads every star of it as one label', async () => {
    await expect(refuseUnlisted(granted('http://*.*.localhost'), 'http://a.b.localhost/')).resolves.toBeUndefined()
    await expect(refuseUnlisted(granted('http://*.*.localhost'), 'http://a.localhost/')).rejects.toThrow()
  })
})
