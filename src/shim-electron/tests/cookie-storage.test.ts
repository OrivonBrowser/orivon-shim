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

  it('is saved by two tabs at the same moment without either failing', async () => {
    const files = new Map<string, string>()
    const fs: CookieFs = {
      readFile: async (path) => files.get(path)!,
      writeFile: async (path, text) => { files.set(path, ''); await Promise.resolve(); files.set(path, text) },
      rename: async (from, to) => { if (!files.has(from)) throw new Error('ENOENT'); files.set(to, files.get(from)!); files.delete(from) },
      mkdir: async () => {}
    }
    const queue = new Map<string, Promise<unknown>>()
    const locks = {
      request: async (name: string, run: () => Promise<unknown>) => {
        const turn = (queue.get(name) ?? Promise.resolve()).then(run)
        queue.set(name, turn.catch(() => {}))
        return await turn
      }
    }
    const [one, two] = [0, 1].map(() => createCookieStorage({ fs: () => fs, folder: () => '/session', locks: () => locks }))
    await Promise.all([one!.save('a longer first'), two!.held!(async () => { await two!.save('second') })])
    expect(['a longer first', 'second']).toContain(await one!.load())
  })

  it('is read and written under one lock of its own name, where the page has locks', async () => {
    const asked: string[] = []
    const locks = { request: async (name: string, run: () => Promise<unknown>) => { asked.push(name); return await run() } }
    const storage = createCookieStorage({ fs: () => undefined, folder: () => '/session', locks: () => locks })
    await expect(storage.held?.(async () => 'done')).resolves.toBe('done')
    expect(asked).toEqual(['orivon-electron-file:/session/Network/Cookies.json'])
    await expect(createCookieStorage({ fs: () => undefined, folder: () => '/session' }).held?.(async () => 'alone')).resolves.toBe('alone')
  })
})
