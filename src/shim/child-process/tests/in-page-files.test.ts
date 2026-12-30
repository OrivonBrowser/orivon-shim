// The files of a program run with `inPage`, whose kernel is in a Worker of its own: each call goes to the page over the port,
// beside the files the start gives it. The page has kept a mode of one of its files, so the store of links, times and modes
// has something to read before a rename. The program is the one the files of the host are judged with
// (../../wasix/tests/files.test.ts).

import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeRecord, LINK_DIR } from '../../fs/link-store.js'
import { recordNameFor } from '../../fs/store-keys.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { offerPageFs } from '../../worker/page-wait.js'
import { type ChildProcess, spawn } from '../index.js'
import { inPage, openPage, removeSite, root, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const page = vi.hoisted(() => ({ waits: false }))
vi.mock('../../worker/page-wait.js', async (original) => ({
  ...await original<typeof import('../../worker/page-wait.js')>(),
  pageWaits: () => page.waits
}))

beforeAll(async () => {
  await setUpSite()
  mkdirSync(join(root, LINK_DIR))
  writeFileSync(join(root, LINK_DIR, recordNameFor('kept')), encodeRecord('kept', { mode: 0o700 }))
  served.set('/files.wasm', fixture('files'))
  served.set('/linux-events.wasm', fixture('linux-events'))
  served.set('/shipped-programs.wasm', fixture('shipped-programs'))
}, 60_000)
beforeEach(async () => { await openPage() })
afterAll(() => {
  vi.unstubAllGlobals()
  removeSite()
})

const expected = (name: string): string => readFileSync(fileURLToPath(new URL(`../../wasix/tests/fixtures/files-expected/${name}.txt`, import.meta.url)), 'utf8')

function start (command: string, name: string, cwd: string): ChildProcess {
  return spawn(command, [name], { argv0: command.slice(1), cwd, env: {}, inPage: inPage(undefined, served.get(command) as Uint8Array) })
}

async function text (stream: NodeJS.ReadableStream | null): Promise<string> {
  let out = ''
  for await (const chunk of stream as AsyncIterable<Buffer>) out += chunk.toString()
  return out
}

describe('the files of a program in the page', () => {
  it.each(['gone', 'names', 'links', 'times'])('are Linux\'s: %s', async (name) => {
    mkdirSync(join(root, name))
    const child = start('/files.wasm', name, `${VIRTUAL_ROOT}/${name}`)
    const closed = once(child, 'close')
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)])
    expect(err).toBe('')
    expect(out).toBe(expected(name))
    expect(await closed).toEqual([0, null])
  }, 60_000)
})

describe('the programs among the files of a start', () => {
  it('are executable, as a package has them, and a file that is none is not', async () => {
    const program = served.get('/shipped-programs.wasm') as Uint8Array
    const at = (name: string): string => `${VIRTUAL_ROOT}/tools/${name}`
    const files = Object.entries({ tool: program, script: new TextEncoder().encode(`#!${at('tool')} child\nnothing of this is read\n`), data: new TextEncoder().encode('data') })
      .map(([name, bytes]) => { served.set(`/tools/${name}`, bytes); return { path: at(name), url: `/tools/${name}`, sha256: sha256(bytes) } })
    const child = spawn('/shipped-programs.wasm', [at('tool'), at('script'), at('data')], { argv0: 'shipped-programs', env: {}, inPage: inPage(files, program) })
    const closed = once(child, 'close')
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)])
    expect(err).toBe('')
    // What the source prints on Linux beside a program and a script of mode 0755, and a file of 0644.
    expect(out).toBe(readFileSync(fileURLToPath(new URL('../../wasix/tests/fixtures/shipped-programs.expected.txt', import.meta.url)), 'utf8'))
    expect(await closed).toEqual([0, null])
  }, 60_000)
})

describe('a program in a page whose code waits with Atomics.wait', () => {
  it('has its files from handles: the page waits on a thread, and never on a program', async () => {
    const REGISTRY = Symbol.for('orivon.page-wait')
    const refuse = (): never => { throw new Error('asked of the page\'s blocking files') }
    page.waits = true
    offerPageFs({ fs: refuse, forFiles: refuse, retried: refuse })
    try {
      mkdirSync(join(root, 'waits'))
      const child = start('/files.wasm', 'times', `${VIRTUAL_ROOT}/waits`)
      const closed = once(child, 'close')
      const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)])
      expect(err).toBe('')
      expect(out).toBe(expected('times'))
      expect(await closed).toEqual([0, null])
      expect((spawns.at(-1) as { orivonMail?: unknown } | undefined)?.orivonMail).toBeUndefined()
    } finally {
      page.waits = false
      delete (globalThis as Record<symbol, unknown>)[REGISTRY]
    }
  }, 60_000)
})

describe('a program in the page that watches a folder', () => {
  it('hears what the page\'s own fs changes there', async () => {
    const fs = await import('../../fs/fs.js') as unknown as typeof import('node:fs')
    const at = `${VIRTUAL_ROOT}/outside/new`
    const steps = [
      async () => { await fs.promises.writeFile(at, 'one') },
      async () => { await fs.promises.writeFile(at, 'two') },
      async () => { await fs.promises.rm(at) }
    ]
    const child = start('/linux-events.wasm', 'outside', VIRTUAL_ROOT)
    const closed = once(child, 'close')
    child.stderr?.resume()
    let out = ''
    for await (const chunk of child.stdout as unknown as AsyncIterable<Buffer>) {
      out += chunk.toString()
      const ready = /ready (\d)\n$/.exec(out)
      if (ready !== null) await steps[Number(ready[1])]?.()
    }
    expect(await closed).toEqual([0, null])
    expect(out).toBe('ready 0\n1 100 new\n1 2 new\n1 8 new\nready 1\n1 2 new\n1 8 new\nready 2\n1 200 new\n')
  }, 60_000)
})
