// What a program looks for and then starts: a system program by its path, and a script by its path or its name on
// PATH, run by what its first line names.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { installGlobals, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../globals.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import promises from '../../fs/promises.js'
import { existsSync } from '../../fs/fs.js'
import { exec, type ChildProcess, spawn } from '../index.js'
import type { SpawnOptions } from '../spawn.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://app.test'
const SERVED: Record<string, string> = {
  '/cli.js': '#!/usr/bin/env node\nconsole.log("served")\n',
  '/run.sh': '#!/bin/sh\necho "served $1"\n',
  '/bin/cli': '#!/bin/sh\necho served-bare\n'
}

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url).pathname
    if (path in SERVED) return new Response(SERVED[path], { headers: { 'content-type': 'text/javascript' } })
    return forkModules.has(url) ? new Response('', { headers: { 'content-type': 'text/javascript' } }) : new Response(null, { status: 404 })
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  await disk.cleanup()
})

async function run (command: string, args: readonly string[] = [], options: SpawnOptions = {}): Promise<{ out: string, code: number | null, error?: string }> {
  const child: ChildProcess = spawn(command, args, options)
  let out = ''
  child.stderr?.on('data', (chunk: Buffer) => { console.log('stderr', chunk.toString()) })
  let error: string | undefined
  child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString() })
  child.on('error', (failed: { code?: string }) => { error = failed.code })
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
  return { out, code, ...(error === undefined ? {} : { error }) }
}

describe('a shell the site may serve', () => {
  it('is asked for again after a request that got no answer', async () => {
    const answered = globalThis.fetch
    let asked = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (new URL(url).pathname === '/bin/dash' && ++asked === 1) throw new TypeError('the network changed')
      return await answered(url)
    })
    await run('dash', ['-c', 'echo one'])
    const after = asked
    await run('dash', ['-c', 'echo two'])
    expect(asked).toBeGreaterThan(after)
  })
})

describe('a system program by its path', () => {
  // The stand-in disk is the host's.
  it.skipIf(process.platform === 'win32')('runs as spawn and exec find it', async () => {
    expect(await run('/bin/sh', ['-c', 'command -v sh ls; test -x /usr/bin/env && test -d /usr/bin && [ -e /usr/local/bin/node ] && echo yes; command -v node; node --version'])).toEqual({ out: `/usr/bin/sh\n/usr/bin/ls\nyes\n/usr/local/bin/node\n${process.version}\n`, code: 0 })
    expect((await run('/usr/bin/which', ['bash'])).code).toBe(0)
    expect((await run('/usr/bin/env', ['sh', '-c', 'echo through-env'])).out).toBe('through-env\n')
    for (const path of ['/bin/git', '/usr/bin/python']) expect(await run(path)).toMatchObject({ error: 'ENOENT' })
  })

  it('is found by a shell that tests, lists and reads it', async () => {
    const line = 'test -d /usr/bin && [ -e /usr/local/bin/node ] && [ -x /bin/sh ] && echo yes; which bash node git; ls /usr/local/bin; head -n 1 /bin/sh; command -v git || echo none'
    // `which` looks along PATH, which without an env is the one of the machine the test runs on.
    const env = { PATH: '/usr/local/bin:/usr/bin:/bin' }
    expect((await run('sh', ['-c', line], { env })).out).toBe('yes\n/usr/bin/bash\n/usr/local/bin/node\nnode\n#!/bin/sh\nnone\n')
    expect(await run('sh', ['-c', 'echo x > /bin/sh'])).toMatchObject({ code: 1 })
  })

  it('has PATH and SHELL that name its folders, in a child too', async () => {
    const target = {} as GlobalsTarget
    installGlobals({ reportError: () => {}, root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    const env = (target.process as { env: Record<string, string> }).env
    expect(env['PATH']?.split(':')).toEqual(['/usr/local/bin', '/usr/bin', '/bin'])
    expect(env['SHELL']).toBe('/bin/sh')
    expect(existsSync(env['SHELL'] as string)).toBe(true)
    expect(await run('sh', ['-c', 'echo $PATH $SHELL'], { env })).toEqual({ out: '/usr/local/bin:/usr/bin:/bin /bin/sh\n', code: 0 })
  })
})

describe('a script started by its path', () => {
  it('runs a shell script of the app folder, found by path and on PATH', async () => {
    await promises.mkdir('tools')
    await promises.writeFile('tools/hello', '#!/bin/sh\necho "hello $1"\n')
    await promises.writeFile('tools/strict.sh', '#!/usr/bin/env bash\nset -u\necho "$0"\n')
    expect(await run('./tools/hello', ['you'])).toEqual({ out: 'hello you\n', code: 0 })
    expect(await run(`${VIRTUAL_ROOT}/tools/hello`, ['there'])).toEqual({ out: 'hello there\n', code: 0 })
    expect(await run('hello', ['path'], { env: { PATH: `${VIRTUAL_ROOT}/tools:/bin` } })).toEqual({ out: 'hello path\n', code: 0 })
    expect((await run('tools/strict.sh')).out).toBe(`${VIRTUAL_ROOT}/tools/strict.sh\n`)
    expect(await new Promise((done) => exec('./tools/hello exec', (_error, out) => done(String(out))))).toBe('hello exec\n')
  })

  it('never looks a bare name up in the working folder of a child given no PATH', async () => {
    await promises.writeFile('lurking', '#!/bin/sh\necho ran\n')
    expect(await run('lurking', [], { env: {} })).toMatchObject({ out: '', error: 'ENOENT' })
    expect((await run('lurking', [], { env: { PATH: '' } })).out).toBe('ran\n')
  })

  it('runs a script the site serves', async () => {
    expect(await run('./run.sh', ['arg'])).toEqual({ out: 'served arg\n', code: 0 })
    expect((await run('bin/cli')).out).toBe('served-bare\n')
  })

  it('runs a node script the site serves, as node runs it', async () => {
    forkModules.set(`${ORIGIN}/cli.js`, (scope) => {
      const process = (scope as unknown as { process: { argv: string[], stdout: { write: (text: string) => void } } }).process
      process.stdout.write(process.argv.slice(2).join(','))
    })
    expect(await run('./cli.js', ['a', 'b'])).toMatchObject({ out: 'a,b', code: 0 })
  })

  it('is ENOENT for an interpreter that is not installed', async () => {
    await promises.writeFile('py', '#!/usr/bin/env python\n')
    await promises.writeFile('other', '#!/opt/bin/sh\n')
    expect(await run('./py')).toMatchObject({ error: 'ENOENT' })
    expect(await run('./other')).toMatchObject({ error: 'ENOENT' })
  })
})
