// `setProgram`: the names a page gives its programs, and every way `child_process` starts one by them. The programs are
// ../../wasix/tests/fixtures/brought-files.c, which says how it was started.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { prepareProgram, type ProgramOption, setProgram, startProgram } from '../../programs.js'
import { type ChildProcess, exec, execFile, execFileSync, fork, spawn, spawnSync } from '../index.js'
import { fetched, openPage, removeSite, root, served, setUpSite, sha256, spawns } from './support/program-site.js'

vi.mock('../../worker/launch-wasix.js', async (original) => ({
  ...await original<typeof import('../../worker/launch-wasix.js')>(),
  loadChildRuntime: () => undefined,
  createChildWorker: (await import('./support/program-site.js')).newKernel
}))

const TABLE = Symbol.for('orivon.programs')
const program = fixture('brought-files')
const npm = new TextEncoder().encode('#!/usr/bin/env node\nrequire("npm")\n')
const option = (more: Partial<ProgramOption> = {}): ProgramOption => ({
  url: '/node.wasm',
  sha256: sha256(program),
  archives: [{ url: '/npm.pack', sha256: sha256(npm), files: [{ path: '/usr/bin/npm', offset: 0, size: npm.length }, { path: '/orivon/app/node_modules/.bin/tool', offset: 0, size: npm.length }] }],
  env: { FROM: 'the-page' },
  ...more
})

const { execPath } = process
beforeAll(async () => {
  await setUpSite()
  served.set('/node.wasm', program)
  served.set('/npm.pack', npm)
  served.set('/orivon-programs/toybox.wasm.gz', readFileSync(fileURLToPath(new URL('../../wasix/programs/toybox.wasm.gz', import.meta.url))))
  mkdirSync(join(root, 'bin'))
  writeFileSync(join(root, 'cli.js'), '#!/usr/bin/env -S node --flag\n')
  writeFileSync(join(root, 'cli.py'), '#!/usr/bin/python\n')
}, 60_000)
beforeEach(async () => {
  await openPage()
  setProgram('node', option())
})
afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[TABLE]
  process.execPath = execPath
})
afterAll(() => {
  vi.unstubAllGlobals()
  removeSite()
})

async function said (child: ChildProcess): Promise<{ out: string, code: number | null }> {
  let out = ''
  child.on('error', (error: Error) => { out += String(error) })
  child.stdout?.on('data', (data: Buffer) => { out += data.toString() })
  child.stderr?.on('data', (data: Buffer) => { out += data.toString() })
  return await new Promise((resolve) => { child.on('close', (code: number | null) => { resolve({ out, code }) }) })
}

const line = (argv: string, from = 'the-page', cwd = '/orivon/app'): { out: string, code: number } => ({ out: `/usr/bin/node ${argv} from ${from} in ${cwd}\n`, code: 7 })

describe('a program a page has set', () => {
  it('is what spawn starts by its name, by its path, by process.execPath and behind env', async () => {
    expect(process.execPath).toBe('/usr/bin/node')
    const env = {}
    expect(await said(spawn('node', ['args', 'a b'], { env }))).toEqual(line('[node] [args] [a b]'))
    expect(await said(spawn(process.execPath, ['args'], { env }))).toEqual(line('[/usr/bin/node] [args]'))
    expect(await said(spawn('/usr/local/bin/node', ['args'], { env, argv0: 'mine' }))).toEqual(line('[mine] [args]'))
    expect(await said(spawn('/usr/bin/env', ['FROM=env', 'node', 'args'], { env }))).toEqual(line('[node] [args]', 'env'))
    expect(await said(spawn('env', ['-i', 'node', 'args']))).toEqual(line('[node] [args]'))
  })

  it('has the caller\'s environment over its own, and starts in the folder asked for', async () => {
    expect(await said(spawn('node', ['args'], { env: { FROM: 'the caller' }, cwd: '/orivon/app/bin' }))).toEqual(line('[node] [args]', 'the caller', '/orivon/app/bin'))
  })

  it('is read before it is started where the page asks, once, and a start made meanwhile tells of what is on its way', async () => {
    // Bytes nobody has read yet in this page: another address of the same ones.
    served.set('/ahead.wasm', program)
    served.set('/ahead.pack', npm)
    const archives = option().archives?.map((each) => ({ ...each, url: '/ahead.pack' }))
    setProgram('node', option({ url: '/ahead.wasm', ...(archives === undefined ? {} : { archives }) }))
    fetched.length = 0
    const ready = prepareProgram('node')
    const loaded: number[] = []
    const early = startProgram('node', ['args'], { env: {} })
    early.on('loading' as 'exit', (({ loaded: now }: { loaded: number }) => { loaded.push(now) }) as never)
    expect(await said(early)).toEqual(line('[node] [args]'))
    await ready
    expect(loaded.at(-1)).toBe(program.length + npm.length)
    expect(await said(startProgram('node', ['args'], { env: {} }))).toEqual(line('[node] [args]'))
    expect([...fetched].sort()).toEqual(['/ahead.pack', '/ahead.wasm'])
  })

  it('is read ahead with its own files where another program is the same bytes, and nobody who asks is told before it is all there', async () => {
    served.set('/two.wasm', program)
    served.set('/one.pack', npm)
    served.set('/other.pack', npm)
    const from = (url: string): ProgramOption => ({ ...option({ url: '/two.wasm' }), archives: (option().archives ?? []).map((each) => ({ ...each, url })) })
    setProgram('node', from('/one.pack'))
    setProgram('twin', from('/other.pack'))
    fetched.length = 0
    const settled: string[] = []
    const asks = async (name: string, as: string): Promise<void> => { await prepareProgram(name); settled.push(as) }
    await Promise.all([asks('node', 'first'), asks('node', 'second'), asks('twin', 'other')])
    expect(settled.indexOf('second')).toBeGreaterThan(settled.indexOf('first'))
    expect([...fetched].sort()).toEqual(['/one.pack', '/other.pack', '/two.wasm'])
    vi.stubGlobal('crossOriginIsolated', false)
    await expect(prepareProgram('node')).rejects.toThrow('cross-origin isolated')
    vi.stubGlobal('crossOriginIsolated', true)
  })

  it('that could not be read ahead is asked for again by the start', async () => {
    const other = Uint8Array.from([...program, 0, 1, 0])
    setProgram('python', option({ url: '/late.wasm', sha256: sha256(other), archives: [] }))
    await expect(prepareProgram('python')).rejects.toThrow('python could not be read')
    served.set('/late.wasm', other)
    expect((await said(startProgram('python', ['args'], { env: {} }))).out).toContain('[python] [args]')
    await expect(prepareProgram('none')).rejects.toThrow('none is no program of this page')
  })

  it('is what a script names in its first line, in the app\'s folder or among the program\'s own files', async () => {
    const env = { PATH: '/orivon/app/node_modules/.bin:/usr/bin' }
    expect(await said(spawn('./cli.js', ['x'], { env }))).toEqual(line('[node] [--flag] [/orivon/app/cli.js] [x]'))
    expect(await said(spawn('npm', ['run', 'x'], { env }))).toEqual(line('[node] [/usr/bin/npm] [run] [x]'))
    expect(await said(spawn('/usr/bin/npm', [], { env }))).toEqual(line('[node] [/usr/bin/npm]'))
    expect(await said(spawn('tool', [], { env }))).toEqual(line('[node] [/orivon/app/node_modules/.bin/tool]'))
  })

  it('says why a script of its files cannot be read', async () => {
    setProgram('node', option({ archives: [{ url: '/npm.pack', sha256: 'c'.repeat(64), files: [{ path: '/usr/bin/npm', offset: 0, size: npm.length }] }] }))
    expect(await said(spawn('npm', [], { env: { PATH: '/usr/bin' } }))).toMatchObject({ out: 'Error: spawn npm ENOENT: /npm.pack is not the file asked for: its SHA-256 differs' })
  })

  it('gives nothing of a script that lies past the end of its archive', async () => {
    setProgram('node', option({ archives: [{ url: '/npm.pack', sha256: sha256(npm), files: [{ path: '/usr/bin/npm', offset: 4, size: npm.length }] }] }))
    expect(await said(spawn('npm', [], { env: { PATH: '/usr/bin' } }))).toMatchObject({ out: `Error: spawn npm ENOENT: /usr/bin/npm lies past the end of its archive, which holds ${String(npm.length)} bytes` })
  })

  it('has its script from a file listed with its size, in pieces and in a pack too', async () => {
    const pieces = { size: 10, parts: [0, 10, 20, 30].map((from) => {
      const part = npm.slice(from, from + 10)
      served.set(`/npm/${String(from)}`, part)
      return { url: `/npm/${String(from)}`, sha256: sha256(part) }
    }) }
    setProgram('node', option({ archives: [], files: [{ path: '/usr/bin/npm', sha256: sha256(npm), size: npm.length, executable: true, pieces }] }))
    expect(await said(spawn('npm', ['x'], { env: { PATH: '/usr/bin' } }))).toEqual(line('[node] [/usr/bin/npm] [x]'))
    const packs = [{ path: '/usr/lib/pack', sha256: sha256(npm), size: npm.length, pieces }]
    const inPack = { path: '/usr/bin/late', sha256: 'a'.repeat(64), size: npm.length, in: { pack: '/usr/lib/pack', offset: 0 } }
    setProgram('node', option({ archives: [], packs, files: [{ ...inPack, executable: true }] }))
    expect(await said(spawn('late', ['x'], { env: { PATH: '/usr/bin' } }))).toEqual(line('[node] [/usr/bin/late] [x]'))
  })

  it('leaves a script among its files that names the shell to the shell, which is handed its text', async () => {
    const script = new TextEncoder().encode('#!/bin/sh\necho "$0: $1"\n')
    served.set('/sh.pack', script)
    setProgram('node', option({ archives: [{ url: '/sh.pack', sha256: sha256(script), files: [{ path: '/usr/bin/greet', offset: 0, size: script.length }] }] }))
    expect(await said(spawn('greet', ['you'], { env: { PATH: '/usr/bin' } }))).toEqual({ out: '/usr/bin/greet: you\n', code: 0 })
  })

  it('is what execFile and a line of exec start', async () => {
    const answer = async (run: (done: (error: unknown, stdout: unknown) => void) => void): Promise<string> => await new Promise((resolve) => { run((_error, stdout) => { resolve(String(stdout)) }) })
    expect(await answer((done) => execFile('node', ['args'], { env: {} }, done as never))).toBe(line('[node] [args]').out)
    expect(await answer((done) => exec('node args "a b" | cat; echo $?', { env: { PATH: '/usr/bin' } }, done as never))).toBe(`${line('[node] [args] [a b]').out}0\n`)
    expect(await answer((done) => exec('npm run x', { env: { PATH: '/usr/bin' } }, done as never))).toBe(line('[node] [/usr/bin/npm] [run] [x]').out)
  })

  it('is what fork starts, with Node\'s channel', async () => {
    const child = fork('/orivon/app/child.js', ['one'], { execArgv: ['ipc'], env: {} })
    expect(child.spawnargs).toEqual(['/usr/bin/node', 'ipc', '/orivon/app/child.js', 'one'])
    const heard: unknown[] = []
    child.on('message', (message: unknown) => {
      heard.push(message)
      if (heard.length === 1) child.send({ back: 'again' })
      else child.disconnect()
    })
    expect(await said(child)).toEqual({ out: '', code: 4 })
    expect(heard).toEqual([{ hello: 'from the program' }, { back: 'again' }])
    expect(spawns.at(-1)?.args).toEqual(child.spawnargs)
    const url = fork(new URL('file:///orivon/app/a%20b.js'), [], { execArgv: ['args'], env: {}, silent: true })
    expect(await said(url)).toEqual(line('[/usr/bin/node] [args] [/orivon/app/a b.js]'))
  })

  it('starts itself by the path it has', async () => {
    const { out } = await said(spawn('node', ['again', '/usr/bin/node', 'args'], { env: {} }))
    expect(out).toBe(`${line('[/usr/bin/node] [args]').out}again: ended with 7\n`)
  })

  it('may have any name, with no other program\'s files', async () => {
    setProgram('python', option({ url: '/node.wasm', archives: [] }))
    const env = { PATH: '/usr/bin' }
    expect((await said(spawn('python', ['args'], { env }))).out).toBe('/usr/bin/python [python] [args] from the-page in /orivon/app\n')
    expect((await said(spawn('./cli.py', ['x'], { env }))).out).toBe('/usr/bin/python [/usr/bin/python] [/orivon/app/cli.py] [x] from the-page in /orivon/app\n')
    expect((await said(spawn('python', ['see', '/usr/bin/npm', '/usr/bin/node'], { env }))).out).toBe('/usr/bin/npm: No such file or directory\n/usr/bin/node: No such file or directory\n')
  })

  it('is refused to a synchronous call, by name', () => {
    expect(() => spawnSync('node', ['args'])).toThrow(/the page has set node to a program/)
    expect(() => execFileSync('/usr/bin/env', ['node', 'args'])).toThrow(/use child_process.execFile/)
  })
})

describe('setProgram', () => {
  it('refuses another program under a name or a path that has one, and takes the same again', () => {
    const other = option({ sha256: 'b'.repeat(64) })
    expect(() => { setProgram('node', other) }).toThrow(/node is another program in this page already, at \/usr\/bin\/node/)
    // The same hash beside another list of sums is another program: the list is what its bytes are checked by.
    expect(() => { setProgram('node', { ...option(), sums: { length: 1, size: 1, sha256: ['0'.repeat(64)] } } as never) }).toThrow(/node is another program in this page already/)
    expect(() => { setProgram('nodejs', { ...other, path: '/usr/bin/node' }) }).toThrow(/node is another program/)
    setProgram('node', option({ archives: [] }))
  })

  it('asks for the addresses it checked, whatever becomes of the list', async () => {
    const url = ['/node.wasm']
    setProgram('node', option({ url }))
    url[0] = 'https://elsewhere.test/node.wasm'
    expect(await said(spawn('node', ['args'], { env: {} }))).toEqual(line('[node] [args]'))
  })

  it.each([
    ['a name with a folder', 'bin/node', {}],
    ['no name', '', {}],
    ['no address', 'x', { url: undefined }],
    ['no hash', 'x', { sha256: undefined }],
    ['a path outside /usr', 'x', { path: '/etc/x' }],
    ['an environment that holds no strings', 'x', { env: { A: 1 } }],
    ['ports, which are given away once', 'x', { sockets: [] }]
  ])('refuses %s', (_what, name, more) => {
    expect(() => { setProgram(name, { ...option(), ...more } as never) }).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }) as Error)
  })
})

describe('without it', () => {
  it('node is what it was', async () => {
    delete (globalThis as Record<symbol, unknown>)[TABLE]
    process.execPath = execPath
    const before = spawns.length
    expect(await said(spawn('node', ['--version']))).toEqual({ out: `${process.version}\n`, code: 0 })
    expect(spawns).toHaveLength(before)
  })
})
