// `spawn` of a WASIX program, option by option, held to what Node on Linux does with the native build of the same
// program (support/spawn-scenarios.mjs records it).

import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { USER } from '../../user.js'
import { hasJspi } from '../../wasi/tests/support/jspi.js'
import { createChildHost } from '../../worker/host.js'
import * as fs from '../../fs/fs.js'
import { useWindowForTests, type ChildrenBridge } from '../host-client.js'
import { exec, spawn } from '../index.js'
import { type SpawnFn, runSpawnSync } from '../spawn-sync.js'
import { asOrdinaryUser } from './support/ordinary-user.js'
import { runScenarios, SCENARIOS } from './support/spawn-scenarios.mjs'
import { openSite, PROGRAM, type Site } from './support/wasix-site.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))
vi.mock('../../wasix/kernel/launch.js', async () => ({ workersGone: async () => {}, createGuestWorker: (await import('./support/wasix-site.js')).createGuestWorker }))

const expected = JSON.parse(readFileSync(new URL('./support/spawn-scenarios.expected.json', import.meta.url), 'utf8')) as Record<string, unknown>

let site: Site

// The recorded run asks for uid 0 as another user, which it is not for root: the tests answer as an ordinary user.
beforeEach(async () => {
  asOrdinaryUser()
  site = await openSite()
})
afterEach(async () => {
  vi.restoreAllMocks()
  useWindowForTests()
  await site.close()
})

function api (): Record<string, unknown> {
  return {
    spawn,
    kill: (pid: number, signal: string) => { site.process.kill(pid, signal) },
    // Whoever runs the tests is the one user a child may run as here, as `checkUser` reads it.
    uid: process.getuid?.() ?? USER.uid,
    gid: process.getgid?.() ?? USER.gid,
    fs: {
      writeFileSync: promisify(fs.writeFile),
      readFileSync: promisify(fs.readFile),
      openSync: promisify(fs.open),
      closeSync: promisify(fs.close)
    }
  }
}

const run = async (name: string): Promise<unknown> => (await runScenarios(api(), PROGRAM, [name]))[name]

async function output (args: readonly string[], options: Parameters<typeof spawn>[2] = {}): Promise<string> {
  const child = spawn(PROGRAM, args, options)
  let text = ''
  child.stdout?.on('data', (data: Buffer) => { text += data.toString() })
  child.stderr?.on('data', (data: Buffer) => { text += data.toString() })
  await new Promise((resolve) => child.on('close', resolve))
  return text
}

describe.skipIf(!hasJspi)('a WASIX child, as Node on Linux gives it', () => {
  it.each(Object.keys(SCENARIOS))('%s', async (name) => {
    expect(await run(name)).toEqual(expected[name])
  })
})

/** The preload's bridge, over the real child host. */
function hostBridge (): ChildrenBridge {
  const connection = new MessageChannel()
  createChildHost(site.disk.orivon as never).addPage(connection.port2)
  const ports = new Map<string, MessagePort>()
  return {
    start: async (start, onMessage) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = (event) => { onMessage(event.data) }
      connection.port1.postMessage({ type: 'start-child', port: port2, start, extra: [] }, [port2])
      const id = String(ports.size)
      ports.set(id, port1)
      return id
    },
    send: (id, message) => { ports.get(id)?.postMessage(message) },
    kill: (id) => { ports.get(id)?.postMessage({ type: 'terminate' }) }
  }
}

describe.skipIf(!hasJspi)('through the app\'s child host', () => {
  it.each(['pipes', 'ipc', 'group'])('%s', async (name) => {
    useWindowForTests({ [Symbol.for('orivon:children')]: hostBridge() })
    expect(await run(name)).toEqual(expected[name])
  })
})

describe.skipIf(!hasJspi)('options.shell', () => {
  it('runs the site\'s own /bin/sh where it serves one, for spawn and exec', async () => {
    const shell = site.served.get(PROGRAM) as Uint8Array
    // A name no other test asked for: what a site serves is looked up once.
    site.served.set('/usr/bin/bash', shell)
    const child = spawn('echo', ['a b', '$HOME'], { shell: '/usr/bin/bash', argv0: 'mine' })
    expect(child.spawnargs).toEqual(['mine', '-c', 'echo a b $HOME'])
    let text = ''
    child.stdout?.on('data', (data: Buffer) => { text += data.toString() })
    await new Promise((resolve) => child.on('close', resolve))
    expect(text).toBe('the site\'s shell, argv0 mine, line: echo a b $HOME\n')
  })

  it('runs the built-in shell where the site serves none, which has three descriptors', async () => {
    const answered = await new Promise<string>((resolve) => { exec('echo built in', (_error, stdout) => { resolve(String(stdout)) }) })
    expect(answered).toBe('built in\n')
    const child = spawn('echo x', { shell: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
    const error = await new Promise<Error>((resolve) => child.on('error', resolve))
    expect(error.message).toContain('stdin, stdout and stderr only')
  })
})

describe.skipIf(!hasJspi)('spawnSync\'s side of a WASIX program', () => {
  it('passes argv0 and input, and answers the output and status', async () => {
    const spawnFn = spawn as unknown as SpawnFn
    const named = await runSpawnSync(spawnFn, { command: PROGRAM, args: ['argv0'], argv0: 'named', env: {}, maxBuffer: 1024 })
    expect(new TextDecoder().decode(named.stdout as Uint8Array)).toBe('named\n')
    const copied = await runSpawnSync(spawnFn, { command: PROGRAM, args: ['cat'], env: {}, maxBuffer: 1024, input: new TextEncoder().encode('in') })
    expect([new TextDecoder().decode(copied.stdout as Uint8Array), copied.status, copied.signal]).toEqual(['in', 0, null])
  })
})
