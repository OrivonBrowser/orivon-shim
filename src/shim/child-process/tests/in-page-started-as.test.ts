// A program of `inPage` that the page names by its path among its files (`argv0`): that is the file it was started from, to
// itself and to what it starts (../../wasix/tests/fixtures/started-as.c), whatever address the site serves it at.

import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { type ChildProcess, spawn } from '../index.js'
import type { InPageFile } from '../in-page-files.js'
import { fetched, inPage, openPage, removeSite, root, served, setUpSite, sha256 } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const program = fixture('started-as')
const ADDRESS = '/built/app.wasm'
const beside = new TextEncoder().encode('data')

beforeAll(async () => {
  await setUpSite()
  served.set(ADDRESS, program)
  served.set('/built/beside', beside)
}, 60_000)
beforeEach(async () => { await openPage() })
afterAll(() => {
  vi.unstubAllGlobals()
  removeSite()
})

async function run (argv0: string | undefined, files: InPageFile[], cwd = VIRTUAL_ROOT, command = ADDRESS): Promise<string[]> {
  const child: ChildProcess = spawn(command, [], { ...argv0 === undefined ? {} : { argv0 }, cwd, env: {}, inPage: inPage(files, program) })
  const closed = once(child, 'close')
  let out = ''
  for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk: Buffer) => { out += chunk.toString() })
  expect(await closed).toEqual([0, null])
  return out.trimEnd().split('\n')
}

const lines = (who: string, exe: string, data: string, name = exe.slice(exe.lastIndexOf('/') + 1)): string[] => [
  `${who} exe: ${exe} (1)`, `${who} by pid: the same`, `${who} realpath: the same`, `${who} stat: 0 0 one file one size`, `${who} may run: yes`,
  `${who} reads: a program`, `${who} beside it: ${data}`, `${who} name: ${name}`
]
const all = (exe: string, data: string): string[] => [...lines('first', exe, data), ...lines('child', exe, data), ...lines('again', exe, data, 'exe')]

const itself = (path: string, more: Partial<InPageFile> = {}): InPageFile => ({ path, url: ADDRESS, sha256: sha256(program), ...more })
const data = (path: string): InPageFile => ({ path, url: '/built/beside', sha256: sha256(beside), size: beside.length })

describe('a program the page names by its file', () => {
  it('is that file, one fetched when it is opened', async () => {
    const at = `${VIRTUAL_ROOT}/.bin/tool`
    fetched.length = 0
    expect(await run(at, [itself(at, { size: program.length, executable: true }), data(`${VIRTUAL_ROOT}/.bin/beside`)])).toEqual(all(at, 'its data'))
    expect(fetched.filter((path) => path === ADDRESS)).toHaveLength(1)
  }, 60_000)

  it('is that file, one there from the start', async () => {
    const at = `${VIRTUAL_ROOT}/game/tool`
    expect(await run(at, [itself(at), data(`${VIRTUAL_ROOT}/game/beside`)])).toEqual(all(at, 'its data'))
  }, 60_000)

  it('is that file below /usr', async () => {
    const at = '/usr/lib/game/tool'
    expect(await run(at, [itself(at, { size: program.length, executable: true }), data('/usr/lib/game/beside')])).toEqual(all(at, 'its data'))
    expect(await run(at, [itself(at, { executable: true }), data('/usr/lib/game/beside')])).toEqual(all(at, 'its data'))
  }, 60_000)

  it('is there by that path where no file of the start is, a relative one from the working folder', async () => {
    mkdirSync(join(root, 'plain'), { recursive: true })
    writeFileSync(join(root, 'plain/beside'), 'data')
    expect(await run(`${VIRTUAL_ROOT}/plain/tool`, [])).toEqual(all(`${VIRTUAL_ROOT}/plain/tool`, 'its data'))
    const [first] = await run('./tool', [], `${VIRTUAL_ROOT}/plain`)
    expect(first).toBe(`first exe: ${VIRTUAL_ROOT}/plain/tool (1)`)
  }, 60_000)

  it('stays the file the site serves where the path is another file, or no path', async () => {
    const at = `${VIRTUAL_ROOT}/other/tool`
    const [first] = await run(at, [{ ...data(at) }]).catch(() => [''])
    expect(first).toBe(`first exe: ${ADDRESS} (1)`)
    // The beginning of the program is not the program.
    const part = program.slice(0, program.length - 1)
    served.set('/built/part', part)
    expect((await run(at, [{ path: at, url: '/built/part', sha256: sha256(part) }]))[0]).toBe(`first exe: ${ADDRESS} (1)`)
    expect((await run('tool', []))[0]).toBe(`first exe: ${ADDRESS} (1)`)
    // Below /usr too, where no file of the site's folder is.
    expect((await run('/usr/lib/other/tool', [data('/usr/lib/other/tool')]))[0]).toBe(`first exe: ${ADDRESS} (1)`)
  }, 60_000)

  it('stays the file the site serves where the page names it by that address alone, in whatever folder it works', async () => {
    mkdirSync(join(root, 'work'), { recursive: true })
    expect((await run(undefined, [], `${VIRTUAL_ROOT}/work`, ADDRESS.slice(1)))[0]).toBe(`first exe: ${ADDRESS} (1)`)
  }, 60_000)
})
