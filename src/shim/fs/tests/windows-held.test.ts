// A file that somebody else has open on Windows, met by the `fs` of the page and of a Worker it serves, on a site with no link and on one
// that has a hard link and a symbolic link somewhere else: there a change of names goes through the store of links (../link-lock.ts), and
// ends the same. The disk words its refusal as the browser does. A program's calls: ../../wasix/tests/windows-held.test.ts.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'
import { loadShim, unloadShim } from './support/shim-on-disk.js'

type Hold = 'shared' | 'alone'
/** How often a call is refused at least before what is in its way is let go of, however slow the machine: that it asks more than once or twice is what is looked for. */
const LEAST_REFUSED = 4
type Member = (...args: never[]) => unknown
type Files = Record<string, Member>

let entry = ''
beforeAll(async () => {
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'held-worker-entry.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', external: ['esbuild']
  })
  entry = built.outputFiles[0]?.text ?? ''
})

let end = async (): Promise<void> => {}
afterEach(async () => {
  await end()
  end = async () => {}
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await unloadShim()
})

const REALMS = ['a page', 'a page that blocks', 'a Worker'] as const

async function start (realm: (typeof REALMS)[number], linked: boolean) {
  vi.stubGlobal('navigator', { platform: 'Win32' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { fs, disk } = await loadShim(realm === 'a page' ? undefined : 'page')
  /** What somebody else has open: `alone` lets nobody move or remove it either. It is let go of `ms` after the first of them was in the way, and not before `LEAST_REFUSED`, so that neither a slow start of the call nor slow tries outlast it. */
  const others = new Map<string, { readonly hold: Hold, readonly ms: number, until?: number }>()
  let refusals = 0
  const lock = join(disk.root, '.orivon-shim-links/lock')
  const refuse = (path: string, moved: boolean): void => {
    const held = others.get(path)
    if (held === undefined || (moved && held.hold === 'shared')) return
    for (const each of others.values()) each.until ??= performance.now() + each.ms
    if ((held.until as number) < performance.now() && refusals >= LEAST_REFUSED) return
    refusals++
    throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'denied' })
  }
  const { orivon } = globalThis as unknown as { orivon: { fs: Files, [SYNCHRONOUS]?: { fs: Files } } }
  for (const files of [orivon.fs, orivon[SYNCHRONOUS]?.fs]) {
    if (files === undefined) continue
    const { rename, rm, open } = files as { rename: Member, rm: Member, open?: Member }
    const checked = (member: Member, check: (...args: string[]) => void): Member => (...args: unknown[]) => {
      const run = (): unknown => { check(...args as string[]); return (member as (...all: unknown[]) => unknown)(...args) }
      return files === orivon.fs ? (async () => await run())() : run()
    }
    files.rename = checked(rename, (from, to) => {
      refuse(from as string, true)
      if (from !== to) refuse(to as string, false)
      const held = others.get(from as string)
      if (held !== undefined) { others.delete(from as string); others.set(to as string, held) }
    })
    files.rm = checked(rm, (path) => { refuse(path as string, true) })
    if (open !== undefined) files.open = checked(open, (path) => { refuse(path as string, true) })
  }
  let call = async (name: string, ...args: string[]): Promise<string | undefined> => {
    const made = (name.endsWith('Sync') ? fs : fs.promises) as unknown as Record<string, (...all: string[]) => unknown>
    try { await made[name]?.(...args); return undefined } catch (error) { return (error as { code?: string }).code ?? String(error) }
  }
  if (linked) {
    await fs.promises.mkdir('elsewhere')
    await fs.promises.writeFile('elsewhere/first', 'linked')
    await fs.promises.link('elsewhere/first', 'elsewhere/second')
    await fs.promises.symlink('first', 'elsewhere/symbolic')
  }
  if (realm === 'a Worker') {
    const { serveOrivon } = await import('../../worker/orivon-server.js')
    const { port1, port2 } = new MessageChannel()
    const server = serveOrivon(port1 as unknown as globalThis.MessagePort, orivon as never)
    const worker = new Worker(entry, { eval: true, workerData: { port: port2 }, transferList: [port2 as never] })
    const said = async (): Promise<unknown> => await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
    await said()
    end = async () => { await worker.terminate(); await server.dispose() }
    call = async (name, ...args) => {
      const answer = said()
      worker.postMessage({ name, args })
      return (await answer as { code?: string }).code
    }
  }
  writeFileSync(join(disk.root, 'to'), 'old')
  writeFileSync(join(disk.root, 'from'), 'new')
  return {
    fs,
    call,
    lock,
    hold: (path: string, hold: Hold, ms: number) => { others.set(path, { hold, ms }) },
    refused: () => refusals,
    text: (path: string) => readFileSync(join(disk.root, path), 'utf8'),
    names: () => readdirSync(disk.root).filter((name) => !name.startsWith('.orivon') && name !== 'elsewhere').sort()
  }
}

describe.each([['with no link', false], ['with links', true]] as const)('on a site %s', (_, linked) => {
  describe.each(REALMS)('%s', (realm) => {
    const kinds = realm === 'a page' ? ['rename'] : ['rename', 'renameSync']
    describe.each(kinds)('%s', (rename) => {
      it.each([
        ['the new file', ['from'], 'alone'],
        ['the file in its place', ['to'], 'alone'],
        ['both', ['from', 'to'], 'alone']
      ] as const)('is made once somebody lets go of %s', async (_name, held, hold) => {
        const on = await start(realm, linked)
        for (const path of held) on.hold(path, hold, 400)
        expect(await on.call(rename, 'from', 'to')).toBeUndefined()
        expect(on.refused()).toBeGreaterThanOrEqual(LEAST_REFUSED)
        expect(on.text('to')).toBe('new')
        expect(on.names()).toEqual(['to'])
      })

      it('moves the file in its place aside where that stays open', async () => {
        const on = await start(realm, linked)
        on.hold('to', 'shared', 60_000)
        expect(await on.call(rename, 'from', 'to')).toBeUndefined()
        expect(on.text('to')).toBe('new')
        expect(on.names()).toEqual(['to'])
      })
    })

    it.each(realm === 'a page' ? [['unlink', 'rm']] : [['unlink', 'rm'], ['unlinkSync', 'rmSync']])('%s and %s say at once that the file is held, as Node does there', async (...calls) => {
      const on = await start(realm, linked)
      on.hold('to', 'alone', 60_000)
      for (const name of calls) expect(await on.call(name, 'to')).toBe('denied')
      expect(on.refused()).toBe(2)
      expect(on.text('to')).toBe('old')
    })
  })
})

it.each(['a page', 'a page that blocks'] as const)('%s renames a file onto one it has open itself, on a site with links', async (realm) => {
  const on = await start(realm, true)
  const { windowsRules } = await import('../../tests/support/windows-host.js')
  const { orivon } = globalThis as unknown as { orivon: { fs: never, [SYNCHRONOUS]?: { fs: never } } }
  windowsRules(orivon.fs, orivon[SYNCHRONOUS]?.fs)
  const file = await on.fs.promises.open('to', 'r')
  await on.fs.promises.rename('from', 'to')
  expect(await file.readFile('utf8')).toBe('old')
  await file.close()
  expect(on.text('to')).toBe('new')
  expect(on.names()).toEqual(['to'])
})

it('a rename that waits leaves the store of links to others meanwhile, and both names of a file as they were', async () => {
  const on = await start('a page', true)
  await on.fs.promises.link('to', 'also')
  // Longer than the five links below may take together.
  on.hold('from', 'alone', 4000)
  let over = false
  const renamed = on.fs.promises.rename('from', 'to').finally(() => { over = true })
  let free = false
  for (let nth = 0; nth < 5; nth++) {
    const before = performance.now()
    await on.fs.promises.link('elsewhere/first', `elsewhere/${String(nth)}`)
    expect(performance.now() - before).toBeLessThan(700)
    expect(over).toBe(false)
    expect(await on.fs.promises.readFile('to', 'utf8')).toBe('old')
    if (readdirSync(on.lock).includes('free')) free = true
  }
  // The store is free between two waits of the rename, and a slow machine may look only as one of the links has it.
  if (!free) await vi.waitFor(() => { expect({ over, free: readdirSync(on.lock).includes('free') }).toEqual({ over: false, free: true }) }, { timeout: 3000, interval: 1 })
  await renamed
  expect([await on.fs.promises.readFile('to', 'utf8'), await on.fs.promises.readFile('also', 'utf8')]).toEqual(['new', 'old'])
})
