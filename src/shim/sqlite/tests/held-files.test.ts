// Windows refuses for a moment to move, remove, make or open what somebody else has open: another realm, or a program that
// looks at every new file. A page's statement bears it at each file call it makes, and so does the lock folder of the kernel.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPage, type Page } from '../../fs/tests/support/page-sync-agent.js'
import { folderFiles } from '../../wasix/kernel/database/folder-files.js'
import type { LockFiles } from '../lock-protocol.js'

const wasmPath = createRequire(import.meta.url).resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')
let root: string
let page: Page

beforeEach(() => { vi.stubGlobal('navigator', { platform: 'Win32' }); root = mkdtempSync(join(tmpdir(), 'orivon-sqlite-held-')); vi.resetModules(); page = openPage(root) })
afterEach(async () => {
  await page.close()
  vi.unstubAllGlobals()
  delete (globalThis as { document?: unknown }).document
  delete (globalThis as { addEventListener?: unknown }).addEventListener
  rmSync(root, { recursive: true, force: true })
})

async function pageDatabase (helper: boolean): Promise<typeof import('../database.js').DatabaseSync> {
  ;(globalThis as { document?: unknown }).document = {}
  const { loadSqliteEngine } = await import('../engine.js')
  await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
  if (helper) {
    const agent = await import('../../fs/sync-agent.js')
    agent.startSyncAgent(page.create)
    await agent.syncAgentReady()
  }
  return (await import('../database.js')).DatabaseSync
}

describe.each([
  ['with the helper', true, false], ['without the helper', false, false], ['with the helper, on a site with links', true, true], ['without the helper, on a site with links', false, true]
] as const)('a page %s', (_, helper, linked) => {
  it.each(['EPERM', 'EBUSY'])('opens, writes and closes a database whose files answer %s at first, whichever call meets it', async (code) => {
    const DatabaseSync = await pageDatabase(helper)
    if (linked) {
      const fs = await import('../../fs/fs.js')
      fs.writeFileSync('elsewhere', 'linked')
      fs.linkSync('elsewhere', 'second')
      fs.symlinkSync('elsewhere', 'symbolic')
    }
    const made = new DatabaseSync('app.sqlite3')
    made.exec('create table t (id integer primary key, body text)')
    made.close()
    const failed: string[] = []
    let rows = 0
    for (let at = 0, met = true; met; at++) {
      let calls = 0
      let refused = 0
      let which = ''
      page.refuses = (name, path) => {
        // The call number `at`, and it again as it is tried again.
        if (calls === at && which === '') which = `${name} ${path}`
        calls++
        if (which !== `${name} ${path}` || refused === 2) return undefined
        refused++
        return code
      }
      try {
        const db = new DatabaseSync('app.sqlite3')
        db.prepare('insert into t (body) values (?)').run(String(at))
        db.close()
        rows++
      } catch (error) {
        failed.push(`${which.replace(/[0-9a-f]{6,}/g, '*')}: ${(error as Error).message}`)
      }
      met = refused > 0
    }
    page.refuses = undefined
    expect(failed).toEqual([])
    expect(rows).toBeGreaterThan(20)
    const db = new NodeDatabaseSync(join(root, 'app.sqlite3'))
    expect(db.prepare('select count(*) as n from t').get()).toEqual({ n: rows })
    db.close()
  })
})

describe('the lock folder of the kernel', () => {
  /** A disk whose every call is refused `times` times, as the browser words it, before it is carried out. */
  function refusing (times: number): { readonly files: LockFiles, readonly made: string[] } {
    const made: string[] = []
    const left = new Map<string, number>()
    const call = (name: string, answer?: unknown) => async (...args: unknown[]): Promise<unknown> => {
      const which = `${name} ${args.filter((arg) => typeof arg === 'string').join(' ')}`
      const still = left.get(which) ?? times
      left.set(which, still - 1)
      made.push(which)
      if (still > 0) throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
      return answer
    }
    const fs = Object.fromEntries(['rename', 'rm', 'mkdir', 'writeFile'].map((name) => [name, call(name)]))
    return { files: folderFiles({ ...fs, readdir: call('readdir', ['a']), stat: call('stat', { mtimeMs: 7 }) } as never), made }
  }

  it('asks again for each call that is refused', async () => {
    const { files } = refusing(2)
    await files.rename('d.lock/w', 'd.lock/n')
    await files.remove('d.lock/s')
    await files.removeFolder('d.lock/c')
    await files.touch('d.lock/s')
    expect(await files.makeFolder('d.lock')).toBe(true)
    expect(await files.list('d.lock')).toEqual(['a'])
    expect(await files.modified('d.lock/s')).toBe(7)
  })

  it('asks once for the writers\' mutex, whose holder is looked for instead', async () => {
    const { files, made } = refusing(2)
    await expect(files.rename('d.lock/n', 'd.lock/w', true)).rejects.toMatchObject({ code: 'denied' })
    expect(made).toHaveLength(1)
  })
})
