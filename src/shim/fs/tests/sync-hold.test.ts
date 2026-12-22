// The hold before a page's entry: it waits only where a first call needs the helper, a held program still hears the
// load events it would have heard, and the helper is forked by the first call that could need it and by nothing sooner.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as node from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAP, openPage, type Page } from './support/page-sync-agent.js'

const forks = vi.hoisted(() => ({ urls: [] as string[] }))
vi.mock('../../child-process/host-client.js', () => ({
  hasChildHost: () => true,
  createRemoteWorker: (start: { url: string }) => {
    forks.urls.push(start.url)
    return { onmessage: null, onerror: null, postMessage: () => {}, terminate: () => {} }
  }
}))

const SLOT = Symbol.for('orivon.shim.sync-ready')
const HELD = Symbol.for('orivon.shim.sync-held')
const realm = globalThis as unknown as Record<string | symbol, unknown>

let root: string
let page: Page
let release: () => void
let document: EventTarget
let window: EventTarget & { onload?: unknown }

beforeEach(() => {
  root = node.mkdtempSync(join(tmpdir(), 'orivon-sync-hold-'))
  forks.urls.length = 0
  vi.resetModules()
  page = openPage(root)
  document = new EventTarget()
  window = new EventTarget()
  realm['document'] = document
  realm['window'] = window
  realm['location'] = new URL('https://app.example/')
})

afterEach(async () => {
  await page.close()
  for (const name of ['document', 'window', 'location', SLOT, HELD, Symbol.for('orivon.shim.sync-names')]) delete realm[name]
  node.rmSync(root, { recursive: true, force: true })
})

const helper = (): void => { realm[SLOT] = async () => { await new Promise<void>((resolve) => { release = resolve }) } }
const markLarge = (): void => {
  node.mkdirSync(join(root, '.orivon-shim-sync'), { recursive: true })
  node.writeFileSync(join(root, '.orivon-shim-sync', 'large'), '')
}

describe('the hold', () => {
  it('runs at once for a program of large files where the site holds none', async () => {
    const { hold } = await import('../sync-hold.js')
    helper()
    let ran = false
    hold(() => { ran = true }, 'large')
    expect(ran).toBe(true)
    expect(realm[HELD]).toBeUndefined()
  })

  it.each(['large', 'always'] as const)('waits for the helper (%s)', async (need) => {
    const { hold } = await import('../sync-hold.js')
    helper()
    if (need === 'large') markLarge()
    let ran = false
    hold(() => { ran = true }, need)
    expect(ran).toBe(false)
    release()
    await realm[HELD]
    expect(ran).toBe(true)
  })

  it('waits for nothing outside a page', async () => {
    const { begin } = await import('../sync-hold.js')
    helper()
    delete realm['document']
    expect(typeof begin('always')).toBe('function')
  })

  it('calls a listener added for a load event that passed while the program was held', async () => {
    const { hold } = await import('../sync-hold.js')
    helper()
    const heard: string[] = []
    const own = document.addEventListener
    hold(() => {
      document.addEventListener('DOMContentLoaded', () => { heard.push('ready') })
      window.addEventListener('load', () => { heard.push('load') })
      document.addEventListener('other', () => { heard.push('never') })
      window.onload = () => { heard.push('onload') }
    }, 'always')
    document.dispatchEvent(new Event('DOMContentLoaded'))
    window.dispatchEvent(new Event('load'))
    expect(heard).toEqual([])
    release()
    await realm[HELD]
    await new Promise((resolve) => setTimeout(resolve))
    expect(heard).toEqual(['ready', 'load', 'onload'])
    expect(document.addEventListener).toBe(own)
  })
})

describe('the helper', () => {
  it('is forked by no load, and by no call the channel answers', async () => {
    const fs = await import('../fs.js')
    fs.writeFileSync('small', 'hi')
    expect(fs.readFileSync('small', 'utf8')).toBe('hi')
    expect(forks.urls).toEqual([])
  }, 60_000)

  it('is forked by the first call past the cap, and the site is marked', async () => {
    const fs = await import('../fs.js')
    node.writeFileSync(join(root, 'big'), new Uint8Array(CAP + 1))
    const made: string[] = []
    Object.assign((realm['orivon'] as { fs: object }).fs, {
      mkdir: async (path: string) => { made.push(path) },
      writeFile: async (path: string) => { made.push(path) }
    })
    expect(() => fs.readFileSync('big')).toThrow(expect.objectContaining({ code: 'limit' }))
    expect(forks.urls).toEqual(['https://app.example/orivon-shim-sync-agent.js'])
    await vi.waitFor(() => { expect(made).toContain('.orivon-shim-sync/large') })
  }, 60_000)

  it('is looked for beside an ES module bundle, at the address the plugin records', async () => {
    const script = Symbol.for('orivon.shim.sync-script')
    realm[script] = 'https://app.example/out/app.js'
    try {
      const agent = await import('../sync-agent.js')
      agent.startSyncAgent()
      expect(forks.urls).toEqual(['https://app.example/out/orivon-shim-sync-agent.js'])
      agent.stopSyncAgent()
    } finally {
      delete realm[script]
    }
  }, 60_000)
})
