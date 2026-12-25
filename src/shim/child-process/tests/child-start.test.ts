// What a child starts with: its directory, its pid and its parent's, `node`'s own flags, its environment, and what
// `spawn` and `execFile` refuse at the call. Run over the real Worker runtime in process, and held beside Node.

import { execFileSync, spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { VIRTUAL_ROOT } from '../../virtual-root.js'
import { asLinuxErrno } from '../../tests/support/linux-errno.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import * as fs from '../../fs/fs.js'
import { type ChildProcess, execFile, fork, spawn } from '../index.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => forkModules.has(url) ? new Response('', { headers: { 'content-type': 'text/javascript' } }) : new Response(null, { status: 404 }))
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  forkModules.clear()
  await disk.cleanup()
})

interface Seen { code: number | null, signal: string | null, out: string, err: string, error?: string | undefined }

function run (child: ChildProcess): Promise<Seen> {
  const seen = { out: '', err: '' } as Seen
  child.stdout?.on('data', (chunk: Buffer) => { seen.out += chunk.toString() })
  child.stderr?.on('data', (chunk: Buffer) => { seen.err += chunk.toString() })
  child.on('error', (failure: { code?: string }) => { seen.error = failure.code })
  return new Promise((resolve) => child.on('close', (code, signal) => { resolve(Object.assign(seen, { code, signal })) }))
}

type Proc = { argv: string[], argv0: string, execArgv: string[], title: string, pid: number, ppid: number, env: Record<string, string>, cwd: () => string, stdout: { write: (text: string) => void } }

/** A script the site serves that writes what `read` finds of its process. */
function serves (name: string, read: (proc: Proc) => unknown): void {
  forkModules.set(`${ORIGIN}/${name}`, (scope) => {
    const { process } = scope as unknown as { process: Proc }
    process.stdout.write(JSON.stringify(read(process)))
  })
}

describe('the directory a child starts in', () => {
  it('reads a relative cwd against the parent\'s, for spawn, execFile and fork', async () => {
    await fs.promises.mkdir(`${VIRTUAL_ROOT}/sub`)
    serves('where.js', (proc) => proc.cwd())
    for (const start of [() => spawn('node', ['/where.js'], { cwd: 'sub' }), () => fork('/where.js', [], { cwd: 'sub', silent: true }), () => spawn('node', ['/where.js'], { cwd: new URL(`file://${VIRTUAL_ROOT}/sub`) })]) {
      expect(JSON.parse((await run(start())).out)).toBe(`${VIRTUAL_ROOT}/sub`)
    }
  })

  it('is the parent\'s own where none is given', async () => {
    await fs.promises.mkdir(`${VIRTUAL_ROOT}/sub`)
    serves('sub/where.js', (proc) => proc.cwd())
    vi.spyOn(process, 'cwd').mockReturnValue(`${VIRTUAL_ROOT}/sub`)
    for (const start of [() => spawn('node', ['where.js']), () => fork('/sub/where.js', [], { silent: true })]) {
      expect(JSON.parse((await run(start())).out)).toBe(`${VIRTUAL_ROOT}/sub`)
    }
  })
})

describe('the pid of a child of node', () => {
  it('is the one its parent reads, and its ppid the parent\'s, as fork\'s is', async () => {
    serves('ids.js', (proc) => [proc.pid, proc.ppid])
    for (const start of [() => spawn('node', ['/ids.js']), () => execFile('node', ['/ids.js']), () => fork('/ids.js', [], { silent: true })]) {
      const child = start()
      expect(JSON.parse((await run(child)).out)).toEqual([child.pid, process.pid])
    }
  })
})

describe('the environment and the flags of node', () => {
  it('reads --env-file as Node does: the environment wins, a later file over an earlier one', async () => {
    const files = { 'a.env': 'A=1\nB="two words"\nexport C=3 # c\n', 'b.env': 'A=2\nD=4\n' }
    for (const [name, text] of Object.entries(files)) await fs.promises.writeFile(`${VIRTUAL_ROOT}/${name}`, text)
    serves('env.js', (proc) => ['A', 'B', 'C', 'D'].map((name) => proc.env[name]))
    const args = ['--env-file=a.env', '--env-file', 'b.env']
    const child = spawn('node', [...args, '/env.js'], { env: { D: 'own' } })
    const dir = mkdtempSync(join(tmpdir(), 'env-file-'))
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
      const node = execFileSync(process.execPath, [...args, '-p', 'JSON.stringify(["A","B","C","D"].map((n) => process.env[n]))'], { cwd: dir, env: { D: 'own' }, encoding: 'utf8' })
      expect(JSON.parse((await run(child)).out)).toEqual(JSON.parse(node))
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('ends as Node does on a missing env file, and goes on for --env-file-if-exists', async () => {
    serves('ok.js', () => 'ran')
    expect(await run(spawn('node', ['--env-file=nope', '/ok.js']))).toMatchObject({ code: 9, out: '', err: 'node: nope: not found\n' })
    expect(await run(spawn('node', ['--env-file-if-exists', 'nope', '/ok.js']))).toMatchObject({ code: 0, out: '"ran"', err: 'nope not found. Continuing without it.\n' })
  })

  it('gives the title, argv0 and execArgv', async () => {
    serves('who.js', (proc) => [proc.title, proc.argv0, proc.execArgv])
    const child = spawn('node', ['--title', 'mine', '--max-old-space-size=900', '/who.js'], { argv0: 'other' })
    expect(JSON.parse((await run(child)).out)).toEqual(['mine', 'other', ['--title', 'mine', '--max-old-space-size=900']])
    expect(JSON.parse((await run(spawn('node', ['/who.js'], { env: { NODE_OPTIONS: '--title="a b"' } }))).out)).toEqual(['a b', 'node', []])
  })

  it.each([
    [['--nonsense'], undefined], [['--no-title'], undefined], [['--max-old-space-size', '900'], undefined], [['-ep', '1'], undefined], [['--require'], undefined],
    [[], '-e 1'], [[], '--nonsense'], [[], '--require "./r.js']
  ])('refuses %j with NODE_OPTIONS %s as Node does', async (args, options) => {
    serves('ok.js', () => 'ran')
    const env = options === undefined ? {} : { NODE_OPTIONS: options }
    const node = nodeSpawnSync(process.execPath, args.length === 0 ? ['-e', '0'] : args, { argv0: 'node', env, encoding: 'utf8', input: '' })
    const seen = await run(spawn('node', args.length === 0 ? ['/ok.js'] : args, { env }))
    expect(seen.code).toBe(node.status)
    // V8 adds its own lines where it is the one that refuses.
    expect(node.stderr).toContain(seen.err.trim())
  })

  it.each([['--expose-gc'], ['--expose_gc']])('gives the child a gc() for %s, as an argument, in NODE_OPTIONS or to fork', async (flag) => {
    const read = 'JSON.stringify([typeof gc, typeof gc(), typeof gc({ execution: "async" }).then])'
    forkModules.set(`${ORIGIN}/gc.js`, (scope) => {
      const { process, gc } = scope as unknown as { process: Proc, gc: (options?: unknown) => unknown }
      process.stdout.write(JSON.stringify([typeof gc, typeof gc(), typeof (gc({ execution: 'async' }) as Promise<void>).then]))
    })
    const node = execFileSync(process.execPath, [flag, '-p', read], { encoding: 'utf8' })
    for (const start of [() => spawn('node', [flag, '/gc.js']), () => spawn('node', ['/gc.js'], { env: { NODE_OPTIONS: flag } }), () => fork('/gc.js', [], { execArgv: [flag], silent: true })]) {
      expect(JSON.parse((await run(start())).out)).toEqual(JSON.parse(node))
    }
  })

  it('finds gc in a new context after v8.setFlagsFromString', async () => {
    const v8 = await import('../../v8/v8.js')
    const vm = await import('../../polyfills/vm.js')
    v8.setFlagsFromString('--expose_gc')
    try {
      expect((vm.runInNewContext('gc') as () => unknown)()).toBeUndefined()
    } finally { delete (globalThis as { gc?: unknown }).gc }
  })

  it('runs node behind env with what env sets', async () => {
    serves('env.js', (proc) => [proc.env.A, proc.env.B, proc.env.K])
    expect(JSON.parse((await run(spawn('env', ['A=1', 'node', '/env.js'], { env: { B: '2', K: 'k' } }))).out)).toEqual(['1', '2', 'k'])
    expect(JSON.parse((await run(spawn('/usr/bin/env', ['-u', 'B', 'node', '/env.js'], { env: { B: '2', K: 'k' } }))).out)).toEqual([null, null, 'k'])
    expect(JSON.parse((await run(spawn('env', ['-i', 'A=1', 'node', '/env.js'], { env: { B: '2' } }))).out)).toEqual(['1', null, null])
  })
})

describe('signals', () => {
  // Windows has few signals.
  it.skipIf(process.platform === 'win32')('takes and refuses the names kill does in Node, and lives through the ones Node\'s child ignores', async () => {
    const script = 'const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 2000)"]); c.on("spawn", () => { const out = ["SIGNOPE", "sigterm_", "SIGCONT", "sigwinch", "SIGURG", "SIGCHLD", 28, 99, -1, "0", "", null].map((s) => { try { return c.kill(s) } catch (e) { return [e.code, e.message] } }); setTimeout(() => { console.log(JSON.stringify([out, c.exitCode, c.signalCode])); c.kill() }, 100) })'
    const node = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }))
    forkModules.set(`${ORIGIN}/waits.js`, () => new Promise<void>(() => {}))
    const child = spawn('node', ['/waits.js'])
    await new Promise((resolve) => child.once('spawn', resolve))
    const out = ['SIGNOPE', 'sigterm_', 'SIGCONT', 'sigwinch', 'SIGURG', 'SIGCHLD', 28, 99, -1, '0', '', null].map((signal) => {
      try { return child.kill(signal as string) } catch (e) { return [(e as { code: string }).code, (e as Error).message] }
    })
    expect([out, child.exitCode, child.signalCode]).toEqual(node)
    const closed = run(child)
    expect(child.kill('sigterm')).toBe(true)
    expect(await closed).toMatchObject({ signal: 'SIGTERM' })
  })
})

describe('what Node refuses at the call', () => {
  const cases = [
    'spawn("a\\0b")', 'spawn("node", ["a\\0b"])', 'spawn("node", [], { env: { A: "x\\0" } })', 'spawn("node", [], { argv0: "\\0" })', 'spawn("node", [], { cwd: "a\\0" })',
    'spawn("node", "abc")', 'spawn("node", 5)', 'spawn("node", [], "x")', 'spawn("node", [], { timeout: -1 })', 'spawn("node", [], { timeout: "1" })', 'spawn("node", [], { timeout: 1.5 })',
    'spawn("node", [], { killSignal: "NOPE" })', 'spawn("node", [], { killSignal: 99 })', 'spawn("node", [], { cwd: 5 })', 'spawn("node", [], { cwd: new URL("http://x/y") })', 'spawn("node", [], { shell: 5 })',
    'fork("x\\0")', 'fork("x.js", "abc")', 'fork("x.js", [], { cwd: 5 })', 'execFile("node", "x")', 'execFile("node", ["-v"], { maxBuffer: -1 })', 'exec("true", { maxBuffer: "1" })', 'execFile("node", ["-v"], { timeout: -1 })'
  ]

  it('throws Node\'s errors', async () => {
    const api = await import('../index.js')
    const script = `const cp = require("child_process"); const { spawn, fork, execFile, exec } = cp; console.log(JSON.stringify([${cases.map((c) => `(() => { try { ${c}; return "none" } catch (e) { return [e.name, e.code, e.message] } })()`).join(',')}]))`
    const node = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' })) as unknown[]
    const seen = cases.map((source) => {
      try {
        // eslint-disable-next-line no-new-func
        new Function('spawn', 'fork', 'execFile', 'exec', source)(api.spawn, api.fork, api.execFile, api.exec)
        return 'none'
      } catch (e) { const { name, code, message } = e as Error & { code: string }; return [name, code, message] }
    })
    expect(seen).toEqual(node)
  })
})

describe('maxBuffer', () => {
  it.each([
    [{ maxBuffer: 5 }, 'héllowörld', ''], [{ maxBuffer: 5, encoding: 'buffer' as const }, 'héllowörld', ''], [{ maxBuffer: 4 }, 'abcdefg', ''], [{ maxBuffer: 5 }, '', 'abcdefghij']
  ])('keeps what came up to the limit, as Node does (%j %s%s)', async (options, stdout, stderr) => {
    forkModules.set(`${ORIGIN}/says.js`, (scope) => {
      const { process } = scope as unknown as { process: { stdout: { write: (t: string) => void }, stderr: { write: (t: string) => void } } }
      if (stdout !== '') process.stdout.write(stdout)
      if (stderr !== '') process.stderr.write(stderr)
    })
    const source = `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)})`
    const script = `require("child_process").execFile(process.execPath, ["-e", ${JSON.stringify(source)}], ${JSON.stringify(options)}, (e, so, se) => console.log(JSON.stringify([e.code, e.message, String(so), String(se)])))`
    const node = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }))
    const seen = await new Promise((resolve) => execFile('node', ['/says.js'], options, (e, so, se) => { resolve([(e as { code?: string }).code, e?.message, String(so), String(se)]) }))
    expect(seen).toEqual(node)
  })
})

describe('a child that never started', () => {
  it('has its exit code by the time it says error, as Node\'s does', async () => {
    const said = async (start: typeof nodeSpawn, asLinux = (exitCode: unknown): unknown => exitCode): Promise<unknown[]> => {
      const seen: unknown[] = []
      const child = start('/no/such/program')
      for (const event of ['error', 'exit', 'close']) child.on(event, () => { seen.push([event, asLinux(child.exitCode), child.signalCode]) })
      await new Promise((resolve) => { child.on('close', resolve) })
      return seen
    }
    expect(await said(spawn as unknown as typeof nodeSpawn)).toEqual(await said(nodeSpawn, (exitCode) => asLinuxErrno('ENOENT', exitCode)))
  })
})
