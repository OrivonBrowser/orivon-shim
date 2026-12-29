// Who answers what a WASIX program asks of a folder the person picked, with the program's kernel in a Worker of its own: the
// page's `ChildProcess`, over messages, for a program `spawn` starts, one of `inPage` among them.

import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPickedDirectory } from '../../../shim-electron/picked-paths.js'
import { directoryHandle } from '../../../shim-electron/tests/support/disk-handles.js'
import { spawn } from '../../child-process/index.js'
import { openPage, removeSite, setUpSite } from '../../child-process/tests/support/program-site.js'
import { fixture } from '../../wasix/tests/support/fixture.js'

vi.mock('../launch.js', async (original) => ({
  ...await original<typeof import('../launch.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('../../child-process/tests/support/program-site.js')).newKernel
}))
// What an `inPage` program starts from.
vi.mock('../launch-wasix.js', async (original) => ({
  ...await original<typeof import('../launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('../../child-process/tests/support/program-site.js')).newKernel
}))

const program = fixture('linux-picked')
let folder = ''

beforeAll(async () => {
  await setUpSite()
  await openPage()
  vi.stubGlobal('fetch', async () => new Response(program.slice()))
}, 60_000)
afterAll(() => { vi.unstubAllGlobals(); removeSite() })
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orivon-picks-'))
  writeFileSync(join(folder, 'notes.txt'), 'notes')
})
afterEach(() => { rmSync(folder, { recursive: true, force: true }) })

describe('a program in a folder the person picked', () => {
  it('is answered by the page that spawned it', async () => {
    const child = spawn('/bin/picked', ['work'], { cwd: registerPickedDirectory(directoryHandle(folder)) })
    let out = ''
    child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
    expect(await once(child, 'close')).toEqual([0, null])
    expect(out).toContain('notes.txt: notes\n')
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('NOTES')
  }, 30_000)

  it('is answered the same where it runs in the page', async () => {
    const child = spawn('/picked.wasm', ['work'], { cwd: registerPickedDirectory(directoryHandle(folder)), inPage: { sha256: createHash('sha256').update(program).digest('hex') } })
    let out = ''
    child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
    expect(await once(child, 'close')).toEqual([0, null])
    expect(out).toContain('notes.txt: notes\n')
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('NOTES')
  }, 30_000)
})
