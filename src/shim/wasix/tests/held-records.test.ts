// The records a run on Node keeps beside a program's files, where Windows refuses for a moment to move, make or open what another process
// has open: a stand-in of Node's `fs` refuses so here, and two processes change one record at once.

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRecord } from '../../fs/link-store.js'
import { LINK_DIR, recordNameFor } from '../../fs/store-keys.js'
import { machineId } from '../kernel/vfs/made/machine-id.js'
import type { Kernel } from '../kernel/types.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { makeExecutable, markPrograms } from './support/executable.js'

/** What is refused: so many calls of `name` on a path that `of` is in, with `code`. */
const scanner = vi.hoisted(() => ({ name: '', of: '', code: '', times: 0, asked: 0 }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  const refusing = (name: 'renameSync' | 'writeFileSync' | 'openSync') => (...args: unknown[]): unknown => {
    if (scanner.name === name && String(args[0]).includes(scanner.of)) {
      scanner.asked++
      if (scanner.times-- > 0) throw Object.assign(new Error(`${scanner.code}: refused, ${name}`), { code: scanner.code })
    }
    return (real[name] as (...all: unknown[]) => unknown)(...args)
  }
  const fs = { ...real, renameSync: refusing('renameSync'), writeFileSync: refusing('writeFileSync'), openSync: refusing('openSync') }
  return { ...fs, default: fs }
})
const refuse = (name: string, code: string, times: number, of = ''): void => { Object.assign(scanner, { name, code, times, of, asked: 0 }) }

const system = process.platform
const on = (platform: string): void => { Object.defineProperty(process, 'platform', { value: platform }) }
let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orivon-held-records-')) })
afterEach(() => {
  refuse('', '', 0)
  on(system)
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const stored = (): string[] => readdirSync(join(root, LINK_DIR))
const modeOf = (key: string): number | undefined => parseRecord(readFileSync(join(root, LINK_DIR, recordNameFor(key))))?.record.mode

describe('a record that somebody has open as a run starts', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('is written once Windows allows it: %s', (code) => {
    on('win32')
    refuse('renameSync', code, 2)
    makeExecutable(root, 'tool')
    expect(scanner.asked).toBe(3)
    expect(stored()).toEqual([recordNameFor('tool')])
    expect(modeOf('tool')).toBe(0o755)
  })

  it('fails the run with the system\'s own words after a second, and leaves nothing beside it', () => {
    on('win32')
    refuse('renameSync', 'EPERM', Infinity)
    const before = performance.now()
    expect(() => { makeExecutable(root, 'tool') }).toThrow('EPERM: refused, renameSync')
    expect(performance.now() - before).toBeGreaterThan(900)
    expect(stored()).toEqual([])
  })

  it.each([['win32', 'EIO'], ['linux', 'EPERM'], ['darwin', 'EBUSY']])('is asked for once where a refusal is the answer: %s, %s', (platform, code) => {
    on(platform)
    refuse('renameSync', code, Infinity)
    expect(() => { makeExecutable(root, 'tool') }).toThrow(code)
    expect(scanner.asked).toBe(1)
  })

  it('keeps a private file\'s mode, which is written only where there is none', () => {
    writeFileSync(join(root, 'key'), 'secret', { mode: 0o600 })
    on('win32')
    refuse('writeFileSync', 'EBUSY', 2, LINK_DIR)
    markPrograms(root)
    // A disk of Windows has no such mode.
    if (system === 'win32') return
    expect(scanner.asked).toBe(3)
    expect(modeOf('key')).toBe(0o600)
  })

  it('marks a program whose file is held as it is looked at, and leaves one that stays held to whoever asks for it', () => {
    writeFileSync(join(root, 'tool'), '\0asm')
    on('win32')
    refuse('openSync', 'EBUSY', 2, 'tool')
    markPrograms(root)
    expect(modeOf('tool')).toBe(0o755)
    rmSync(join(root, LINK_DIR), { recursive: true })
    refuse('openSync', 'EBUSY', Infinity, 'tool')
    markPrograms(root)
    expect(readdirSync(root)).toEqual(['tool'])
  })
})

/** Run before the program where the system is not Windows: no two processes rename onto one name at once, the later is refused. */
const AS_WINDOWS = `
const fs = require('node:fs')
const { renameSync } = fs
let refused = 0
fs.renameSync = (from, to) => {
  let claim
  try { claim = fs.openSync(to + '.claim', 'wx') } catch { refused++; throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' }) }
  try { renameSync(from, to) } finally { fs.closeSync(claim); fs.unlinkSync(to + '.claim') }
}
Object.defineProperty(process, 'platform', { value: 'win32' })
process.on('exit', () => { console.log(refused) })
`

it('two processes change one record 2,000 times each at once', async () => {
  const built = await esbuild.build({
    stdin: { contents: "import { makeExecutable } from './executable.js'\nfor (let n = 0; n < 2000; n++) makeExecutable(process.argv[2], 'tool')", resolveDir: join(import.meta.dirname, 'support') },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
  })
  const scripts = join(root, 'scripts')
  const site = join(root, 'site')
  for (const folder of [scripts, site]) mkdirSync(folder)
  const script = join(scripts, 'run.cjs')
  writeFileSync(script, `${system === 'win32' ? '' : AS_WINDOWS}${built.outputFiles[0]?.text ?? ''}`)
  const run = async (): Promise<{ code: number | null, said: string, errors: string }> => await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, site])
    let said = ''
    let errors = ''
    child.stdout.on('data', (data) => { said += String(data) })
    child.stderr.on('data', (data) => { errors += String(data) })
    child.once('error', reject)
    child.once('close', (code) => { resolve({ code, said, errors }) })
  })
  const ended = await Promise.all([run(), run()])
  expect(ended.map(({ code, errors }) => ({ code, errors }))).toEqual([{ code: 0, errors: '' }, { code: 0, errors: '' }])
  // The two did meet.
  if (system !== 'win32') expect(ended.reduce((sum, { said }) => sum + Number(said), 0)).toBeGreaterThan(0)
  expect(readdirSync(join(site, LINK_DIR))).toEqual([recordNameFor('tool')])
}, 120_000)

describe('/etc/machine-id', () => {
  const KEY = '.orivon-shim-machine-id'
  const ID = '0123456789abcdef0123456789abcdef'
  async function asked (times: number, held = true): Promise<string> {
    vi.stubGlobal('navigator', { platform: 'Win32' })
    if (held) writeFileSync(join(root, KEY), ID)
    const { orivon } = await createRealDiskFs(root)
    const { open } = orivon.fs
    let left = times
    const fs = { ...orivon.fs, open: async (...args: Parameters<typeof open>) => {
      if (left-- > 0) throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
      return await open(...args)
    } }
    return await machineId({ options: { fs } } as unknown as Kernel)
  }

  it('is the one the site has, where somebody has its file open for a moment', async () => {
    expect(await asked(2)).toBe(ID)
  })

  it('is not written over where its file stays held', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const id = asked(Infinity)
      await vi.runAllTimersAsync()
      await vi.waitFor(async () => { await vi.runAllTimersAsync(); expect(await Promise.race([id, undefined])).toMatch(/^[0-9a-f]{32}$/) }, { timeout: 5000 })
    } finally {
      vi.useRealTimers()
    }
    expect(readFileSync(join(root, KEY), 'utf8')).toBe(ID)
  })

  it('is made and kept where there is none', async () => {
    const id = await asked(0, false)
    expect(readFileSync(join(root, KEY), 'utf8')).toBe(id)
  })
})
