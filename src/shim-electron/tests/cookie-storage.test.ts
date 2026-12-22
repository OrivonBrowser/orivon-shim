// The cookie file is replaced whole: a write cut short leaves the one before.

import { describe, expect, it } from 'vitest'
import { createCookieStorage, type CookieFs } from '../cookie-storage.js'

describe('the cookie file', () => {
  it('is written beside itself and moved over, so a write that is cut leaves the earlier one', async () => {
    const files = new Map<string, string>()
    let cut = false
    const fs: CookieFs = {
      readFile: async (path) => files.get(path)!,
      writeFile: async (path, text) => {
        if (cut) { files.set(path, text.slice(0, 2)); throw new Error('cut') }
        files.set(path, text)
      },
      rename: async (from, to) => { files.set(to, files.get(from)!); files.delete(from) },
      mkdir: async () => {}
    }
    const storage = createCookieStorage({ fs: () => fs, folder: () => '/session' })
    await storage.save('first')
    cut = true
    await expect(storage.save('second')).rejects.toThrow('cut')
    expect(await storage.load()).toBe('first')
    cut = false
    await storage.save('third')
    expect([await storage.load(), [...files.keys()]]).toEqual(['third', ['/session/Network/Cookies.json']])
  })
})
