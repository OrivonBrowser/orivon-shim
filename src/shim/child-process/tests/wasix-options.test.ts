// What the shipped path (worker/runtime-spawn-wasix.ts) hands a WASIX program's kernel: each option of `KernelOptions`
// is seen at work from a program `spawn` started. Every Worker here shares this file's one realm, which a browser gives
// each of its own, so the test of the locks comes before the one that leaves a watcher behind.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { USER } from '../../user.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { NOTICES } from '../../worker/sync-channel.js'
import { spawn } from '../index.js'
import { openSite, PROGRAM, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ workersGone: async () => {}, createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

let site: Site

beforeEach(async () => { site = await openSite() })
afterEach(async () => { await site.close() })

async function output (args: readonly string[], options: Parameters<typeof spawn>[2] = {}): Promise<string> {
  const child = spawn(PROGRAM, args, options)
  let text = ''
  child.stdout?.on('data', (data: Buffer) => { text += data.toString() })
  child.stderr?.on('data', (data: Buffer) => { text += data.toString() })
  await new Promise((resolve) => child.on('close', resolve))
  return text
}

describe.skipIf(!hasJspi)('what the shipped path hands a program\'s kernel', () => {
  it('the computer: the site\'s host name, the page\'s processors and storage, the user and the number', async () => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 3, locks: navigator.locks, storage: { estimate: async () => ({ quota: 8 * 1024 * 1024, usage: 0 }) } })
    const child = spawn(PROGRAM, ['machine'])
    let text = ''
    child.stdout?.on('data', (data: Buffer) => { text += data.toString() })
    await new Promise((resolve) => child.on('close', resolve))
    expect(text).toBe(`host=app.test cpus=3 space=0 blocks=${8 * 1024 * 1024} uid=${USER.uid} pid=${String(child.pid)}\n`)
  })

  it('the origin\'s locks', async () => {
    const asked = vi.spyOn(navigator.locks, 'request')
    expect(await output(['lock'])).toBe('lock=0\n')
    expect(asked).toHaveBeenCalled()
    asked.mockRestore()
  })

  it('a watcher of the site\'s files, which hears what the page writes', async () => {
    // The page is another realm than the program's Worker, which hears of its writes on the channel every realm of the site has.
    const page = new BroadcastChannel(NOTICES)
    const child = spawn(PROGRAM, ['watch'])
    let text = ''
    child.stdout?.on('data', (data: Buffer) => {
      text += data.toString()
      if (text !== 'ready\n') return
      void site.disk.orivon.fs.writeFile('made-by-the-page', new Uint8Array(1)).then(() => { page.postMessage({ t: 'fs', path: 'made-by-the-page', kind: 'rename' }) })
    })
    await new Promise((resolve) => child.on('close', resolve))
    page.close()
    expect(text).toBe('ready\ncreated made-by-the-page\n')
  })

  it('the files the site serves, for a program that runs another', async () => {
    expect(await output(['again'])).toBe('again\n')
  })

  it('the site\'s network', async () => {
    const connect = vi.fn(async () => { throw Object.assign(new Error('refused'), { name: 'OrivonError', code: 'denied' }) })
    vi.stubGlobal('orivon', { ...site.disk.orivon, net: { connect } })
    expect(await output(['connect'])).toBe('connect=-1\n')
    expect(connect).toHaveBeenCalled()
  })

  it('a terminal of the size asked for', async () => {
    expect(await output(['tty'], { terminal: { columns: 90, rows: 20 } })).toBe('tty=111 size=90x20\r\n')
  })
})
