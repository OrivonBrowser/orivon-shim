// An Electron utility process end to end in Node: `utilityProcess.fork` of the runtime composed over the real parts,
// the page's launch (../utility.ts), and the Worker's half (../utility-runtime.ts) run in-process behind the launch's
// Worker seam (support/in-process-utility.ts). A real directory stands in for the broker, since a launch always
// serves the Worker its `orivon`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { installGlobals } from '../../globals.js'
import type { GlobalsTarget } from '../../globals-types.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../../virtual-root.js'
import type { BootConfig } from '../../../shim-electron/boot-contract.js'
import { MessageChannelMain, type MessagePortMain } from '../../../shim-electron/ipc.js'
import { registerUtilityLaunch } from '../../../shim-electron/utility-process.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { createUtilityLaunch, launchUtilityProcess } from '../utility.js'
import type { ParentPort, UtilityScope } from '../utility-runtime.js'
import { InProcessUtilityWorker, refused, scripts, unavailable, utilityWorkers } from './support/in-process-utility.js'
import { endAll, once, stubPageProcess, utilityPage, type UtilityPage } from './utility-page.js'

const SITE = 'https://utility-unit.test'
const APP = '/orivon/app/.orivon/install/app'
const MAIN_DIRNAME = `${APP}/build/main`
const SERVER = `${SITE}/orivon-electron/process-0.js`
const BACKEND = `${SITE}/orivon-electron/process-1.js`
const MODULE_SERVER = `${SITE}/orivon-electron/process-2.js`
const RUNTIME = `${SITE}/orivon-electron/utility-process.js`

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {
    'server.ts': { url: 'orivon-electron/process-0.js', format: 'iife' },
    'build/backend/bundle.js': { url: 'orivon-electron/process-1.js', format: 'esm' },
    'module-server.mts': { url: 'orivon-electron/process-2.js', format: 'esm' }
  },
  processRuntime: 'orivon-electron/utility-process.js',
  dev: false,
  files: null,
  identity: { electron: '39.0.0', chrome: '142.0.0.0', identify: true },
  appPath: APP,
  mainDirname: MAIN_DIRNAME
}

/** `process` as a script of the Worker reads it. */
interface UtilityProcessObject {
  type?: string
  argv: string[]
  execArgv: string[]
  env: Record<string, string | undefined>
  versions: Record<string, string>
  resourcesPath: string
  parentPort: ParentPort
  stdout: { write: (text: string) => void }
  exit: (code?: number) => never
  cwd: () => string
}
const processOf = (scope: UtilityScope): UtilityProcessObject => scope.process as unknown as UtilityProcessObject
type Require = (id: string) => unknown

let disk: RealDiskFs
let page: UtilityPage | undefined

/** The runtime of a built page whose main has run. */
async function started (config: BootConfig = CONFIG): Promise<UtilityPage> {
  page = await utilityPage(config, `${SITE}/sub/index.html`, disk.orivon as Orivon)
  return page
}

const settle = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 10) }) }

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  stubPageProcess()
  registerUtilityLaunch(createUtilityLaunch((url, options) => new InProcessUtilityWorker(url, options) as unknown as Worker))
})

afterEach(async () => {
  await endAll(page)
  page = undefined
  registerUtilityLaunch(null)
  scripts.clear()
  unavailable.clear()
  refused.clear()
  utilityWorkers.length = 0
  vi.unstubAllGlobals()
  await disk.cleanup()
})

describe('utilityProcess.fork', () => {
  it('answers the process\'s own require.resolve with its loader, a built-in by the name it was asked for', async () => {
    scripts.set(SERVER, (scope) => {
      const { resolve } = scope.require as unknown as { resolve: (request: string) => string }
      // Only built-ins: a file is looked up synchronously, which blocks this test's one thread.
      processOf(scope).parentPort.postMessage([resolve('fs'), resolve('node:path')])
      processOf(scope).exit(0)
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`)
    const exit = once(child, 'exit')

    expect(await once(child, 'message')).toEqual([['fs', 'node:path']])
    await exit
  })

  it('returns before anything runs; then spawn, a message each way, and exit with the code of process.exit', async () => {
    scripts.set(SERVER, (scope) => {
      const process = processOf(scope)
      process.parentPort.postMessage({ type: process.type, argv: process.argv, env: process.env.MODE, cwd: process.cwd(), electron: process.versions.electron, resourcesPath: process.resourcesPath })
      process.parentPort.on('message', ({ data, ports }: { data: { ask: number }, ports: unknown[] }) => {
        process.parentPort.postMessage({ answer: data.ask * 2, ports: ports.length })
        process.exit(3)
      })
    })
    const { utilityProcess } = await started()
    const log: unknown[] = []

    const child = utilityProcess.fork(`${MAIN_DIRNAME}/server.js`, ['--subprocess', '1.0.0'], { env: { MODE: 'test' } })
    log.push('fork returned', child.pid)
    child.on('spawn', () => { log.push('spawn', typeof child.pid) })
    child.on('message', (message: unknown) => { log.push(message) })
    child.postMessage({ ask: 21 })
    const [code] = await once(child, 'exit')

    expect(log).toEqual([
      'fork returned', undefined,
      'spawn', 'number',
      // The working directory is the page's own where fork names none.
      { type: 'utility', argv: ['', `${MAIN_DIRNAME}/server.js`, '--subprocess', '1.0.0'], env: 'test', cwd: VIRTUAL_ROOT, electron: '39.0.0', resourcesPath: '/orivon/app/.orivon/install' },
      { answer: 42, ports: 0 }
    ])
    expect(code).toBe(3)
    expect(child.pid).toBeUndefined()
    expect(utilityWorkers).toHaveLength(1)
    expect(utilityWorkers[0]).toMatchObject({ url: RUNTIME, options: { type: 'classic', name: 'Node Utility Process' } })
  })

  it('gives the process `options.execArgv` as its `process.execArgv`, and none where none was given', async () => {
    scripts.set(SERVER, (scope) => {
      const { parentPort, execArgv, exit } = processOf(scope)
      parentPort.postMessage(execArgv)
      exit(0)
    })
    const { utilityProcess } = await started()
    const said: unknown[] = []
    for (const options of [{ execArgv: ['--expose-internals', '--max-old-space-size=100'] }, {}]) {
      const child = utilityProcess.fork(`${APP}/server.ts`, [], options)
      child.on('message', (message: unknown) => { said.push(message) })
      await once(child, 'exit')
    }

    expect(said).toEqual([['--expose-internals', '--max-old-space-size=100'], []])
  })

  it('keeps what the parent posts until the process first listens, in order, and again while it has no listener', async () => {
    scripts.set(SERVER, (scope) => {
      const { parentPort } = processOf(scope)
      setTimeout(() => {
        parentPort.once('message', ({ data }: { data: string }) => {
          parentPort.postMessage(`first listener: ${data}`)
          setTimeout(() => { parentPort.on('message', (event: { data: string }) => { parentPort.postMessage(`second listener: ${event.data}`) }) }, 20)
        })
      }, 20)
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`)
    const heard: unknown[] = []
    child.on('message', (message: unknown) => { heard.push(message) })
    child.postMessage('one')
    child.postMessage('two')
    await once(child, 'spawn')
    child.postMessage('three')

    await vi.waitFor(() => { expect(heard).toHaveLength(3) })
    expect(heard).toEqual(['first listener: one', 'second listener: two', 'second listener: three'])
  })

  it('ends the Worker on kill, and the parent hears exit with 0', async () => {
    scripts.set(SERVER, () => {})
    const { utilityProcess, electron } = await started()
    const gone: unknown[] = []
    electron.app.on('child-process-gone', (_event: unknown, details: unknown) => { gone.push(details) })
    const child = utilityProcess.fork(`${APP}/server.ts`)
    expect(child.kill()).toBe(false)
    await once(child, 'spawn')

    const exit = once(child, 'exit')
    expect(child.kill()).toBe(true)
    expect(await exit).toEqual([0])
    expect(utilityWorkers[0]!.terminated).toBe(true)
    expect(child.pid).toBeUndefined()
    expect(child.kill()).toBe(false)
    expect(gone).toEqual([])
  })

  it('reports an error the process does not catch as Electron does: its stack on stderr, exit with 1, and app told of an abnormal exit', async () => {
    scripts.set(SERVER, (scope) => {
      processOf(scope).parentPort.on('message', () => { throw new Error('the backend broke') })
    })
    const { utilityProcess, electron } = await started()
    const gone: unknown[] = []
    electron.app.on('child-process-gone', (_event: unknown, details: unknown) => { gone.push(details) })
    const child = utilityProcess.fork(`${APP}/server.ts`, [], { stdio: 'pipe', serviceName: 'backend' })
    let stderr = ''
    ;(child.stderr as { on: (event: string, listener: (chunk: Uint8Array) => void) => void }).on('data', (chunk) => { stderr += new TextDecoder().decode(chunk) })
    child.postMessage('go')

    expect(await once(child, 'exit')).toEqual([1])
    expect(stderr).toContain('Error: the backend broke')
    expect(gone).toEqual([{ type: 'Utility', reason: 'abnormal-exit', exitCode: 1, serviceName: 'node.mojom.NodeService', name: 'backend' }])
    expect(child.stderr).toBeNull()
  })

  it('gives the process its output streams where stdio pipes them', async () => {
    scripts.set(SERVER, (scope) => {
      processOf(scope).stdout.write('listening\n')
      processOf(scope).exit(0)
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`, [], { stdio: ['ignore', 'pipe', 'ignore'] })
    expect(child.stderr).toBeNull()
    const stream = child.stdout as { on: (event: string, listener: (chunk: Uint8Array) => void) => void }
    let stdout = ''
    stream.on('data', (chunk) => { stdout += new TextDecoder().decode(chunk) })
    const ended = new Promise<void>((resolve) => { stream.on('end', () => { resolve() }) })

    expect(await once(child, 'exit')).toEqual([0])
    // As with a child of Node, what the process wrote last may reach the stream after `exit`; the stream ends once it has.
    await ended
    expect(stdout).toBe('listening\n')
  })

  it('passes ports both ways: a MessagePortMain and a page port to the process, and a port of the process to its parent', async () => {
    scripts.set(SERVER, (scope) => {
      const { parentPort } = processOf(scope)
      parentPort.on('message', ({ data, ports }: { data: string, ports: MessagePortMain[] }) => {
        if (data !== 'take these') return
        for (const [index, port] of ports.entries()) port.postMessage(`through port ${index}`)
        const own = new MessageChannel()
        own.port1.postMessage('through the port of the process')
        parentPort.postMessage({ port: own.port2 }, [own.port2])
      })
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`)
    const main = new MessageChannelMain()
    const page = new MessageChannel()
    const heard: unknown[] = []
    main.port1.on('message', ({ data }: { data: unknown }) => { heard.push(data) })
    main.port1.start()
    page.port1.onmessage = (event) => { heard.push(event.data) }

    child.postMessage('take these', [main.port2, page.port2])
    const [message] = await once(child, 'message') as [{ port: MessagePort }]
    message.port.onmessage = (event) => { heard.push(event.data) }

    await vi.waitFor(() => { expect(heard).toHaveLength(3) })
    expect(heard.sort()).toEqual(['through port 0', 'through port 1', 'through the port of the process'])
    page.port1.close()
    message.port.close()
    main.port1.close()
  })

  it('throws by name for a path the build did not list, and starts nothing', async () => {
    const { utilityProcess } = await started()
    expect(() => utilityProcess.fork(`${MAIN_DIRNAME}/other.js`)).toThrow(expect.objectContaining({
      name: 'ElectronShimError', reason: 'invalid-usage', message: expect.stringContaining('List its source file under `electron.processes` in orivon.json') as string
    }))
    expect(utilityWorkers).toEqual([])
  })

  it('tells of a Worker that never started: exit with 1 and no spawn, the cause reported, and app told the launch failed', async () => {
    unavailable.add(RUNTIME)
    const { utilityProcess, electron, reported } = await started()
    const gone: unknown[] = []
    electron.app.on('child-process-gone', (_event: unknown, details: unknown) => { gone.push(details) })
    const child = utilityProcess.fork(`${APP}/server.ts`)
    let spawned = false
    child.on('spawn', () => { spawned = true })

    expect(await once(child, 'exit')).toEqual([1])
    expect(spawned).toBe(false)
    expect((reported[0] as Error).message).toBe(`the child's Worker failed to start: the script at '${RUNTIME}' failed to load`)
    expect(gone).toEqual([expect.objectContaining({ reason: 'launch-failed', exitCode: 1 })])
  })

  it('says of a Worker the browser refused with no reason that it gave none, the site\'s script it loads, and what to check', async () => {
    refused.add(RUNTIME)
    const { utilityProcess, reported } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`)

    expect(await once(child, 'exit')).toEqual([1])
    expect(reported).toHaveLength(1)
    expect(reported[0]).toMatchObject({
      code: 'ENOEXEC',
      message: `the child's Worker failed to start and the browser gave no reason: check that the host serves ${RUNTIME}, and the headers it sends`
    })
  })
})

describe('the Worker the page itself makes for a process', () => {
  it('starts from a blob: script that loads the site\'s script: by importScripts for a classic process, as an import for an ES module, under the process\'s name', async () => {
    const made: Array<{ url: string, options: unknown }> = []
    vi.stubGlobal('Worker', class {
      constructor (url: string, options: { type: 'classic' | 'module', name: string }) {
        made.push({ url, options })
        // What the blob loads is the site's script, so the stand-in runs that script's half.
        return new InProcessUtilityWorker(RUNTIME, options)
      }
    })
    registerUtilityLaunch(launchUtilityProcess)
    scripts.set(SERVER, (scope) => { processOf(scope).exit(0) })
    scripts.set(MODULE_SERVER, (scope) => { processOf(scope).exit(0) })
    const { utilityProcess } = await started()
    for (const file of ['server.ts', 'module-server.mts', 'server.ts']) {
      expect(await once(utilityProcess.fork(`${APP}/${file}`, [], { serviceName: 'backend' }), 'exit')).toEqual([0])
    }

    const text = async (url: string): Promise<string> => await (await fetch(url)).text()
    expect(made.map(({ options }) => options)).toEqual([{ type: 'classic', name: 'backend' }, { type: 'module', name: 'backend' }, { type: 'classic', name: 'backend' }])
    expect(made[0]!.url).toMatch(/^blob:/)
    expect(await text(made[0]!.url)).toBe(`importScripts("${RUNTIME}")\n`)
    expect(await text(made[1]!.url)).toBe(`import "${RUNTIME}"\n`)
    // One script for an address and a kind, however many processes start from it.
    expect(made[2]!.url).toBe(made[0]!.url)
  })

  it('gives the process the address of the site\'s script, not the one its Worker started from', async () => {
    scripts.set(SERVER, (scope) => {
      const location = scope.location as { href: string, origin: string }
      processOf(scope).parentPort.postMessage([location.href, location.origin])
    })
    const { utilityProcess } = await started()
    expect(await once(utilityProcess.fork(`${APP}/server.ts`), 'message')).toEqual([[RUNTIME, SITE]])
  })
})

describe('a listed file the process loads by its path', () => {
  it('answers require with the exports a classic bundle left, run once, and an import() with the namespace of a module', async () => {
    let ran = 0
    scripts.set(`${SITE}/orivon-electron/process-3.js`, (scope) => {
      ran++
      scope.__orivonElectronProcess = { name: 'classic helper' }
    })
    // A CommonJS file bundled as an ES module: its `module.exports` is the one export, `default`.
    scripts.set(BACKEND, () => ({ default: { initApp: (dev: boolean) => `backend up, dev ${String(dev)}` } }))
    scripts.set(SERVER, async (scope) => {
      const require = scope.require as Require
      const { parentPort, env } = processOf(scope)
      const helper = require(`${APP}/lib/helper.js`) as { name: string }
      // What a bundle makes of `await import(path)` where it cannot read the path.
      const backend = await Promise.resolve().then(() => require(env.backendScript as string)) as { initApp: (dev: boolean) => string, default: { initApp: unknown } }
      parentPort.postMessage([helper.name, require(`${APP}/lib/helper.js`) === helper, backend.initApp(false), typeof backend.default.initApp])
    })
    const config: BootConfig = { ...CONFIG, processes: { ...CONFIG.processes, 'lib/helper.js': { url: 'orivon-electron/process-3.js', format: 'iife' } } }
    const { utilityProcess } = await started(config)
    const child = utilityProcess.fork(`${MAIN_DIRNAME}/server.js`, [], { env: { backendScript: `file://${APP}/build/backend/bundle.js` } })

    expect(await once(child, 'message')).toEqual([['classic helper', true, 'backend up, dev false', 'function']])
    expect(ran).toBe(1)
  })

  it('answers the built-ins and electron as a bundle with the modules shared asks for them, and its __dirname', async () => {
    scripts.set(SERVER, (scope) => {
      const shared = scope.__orivonElectron as { env: { config: { appPath: string, mainDirname: string } }, runtime: { require: Require, process: (role: string) => unknown } }
      const electron = shared.runtime.require('electron') as { net: { fetch: () => unknown }, app?: unknown }
      let refusal = ''
      try { electron.net.fetch() } catch (error) { refusal = `${(error as { name: string }).name} ${(error as { api: string }).api}` }
      processOf(scope).parentPort.postMessage([
        typeof (shared.runtime.require('node:path') as { join: unknown }).join,
        shared.runtime.require('fs') === (scope.require as Require)('node:fs'),
        shared.runtime.process('process') === scope.process,
        shared.env.config.appPath, shared.env.config.mainDirname,
        electron === shared.runtime.require('electron/utility'), electron.app, refusal
      ])
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`)
    expect(await once(child, 'message')).toEqual([['function', true, true, APP, MAIN_DIRNAME, true, undefined, 'ElectronShimError net.fetch']])
  })

  it('runs a process built as an ES module in a module Worker, which loads no classic bundle', async () => {
    scripts.set(MODULE_SERVER, (scope) => {
      const { parentPort } = processOf(scope)
      try {
        ;(scope.require as Require)(`${APP}/server.ts`)
      } catch (error) {
        parentPort.postMessage((error as Error).message)
      }
      return {}
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/module-server.mjs`)
    const [message] = await once(child, 'message')
    expect(utilityWorkers[0]!.options.type).toBe('module')
    expect(message).toContain("'server.ts' is built as a classic script")
  })

  it('says where to list a file that is neither listed nor among the app\'s files', async () => {
    const missing = (): never => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }) }
    vi.stubGlobal('orivon', { ...disk.orivon, fs: { ...disk.orivon.fs, readFileSync: missing } })
    scripts.set(SERVER, (scope) => {
      try {
        ;(scope.require as Require)(`${APP}/build/other/bundle.js`)
      } catch (error) {
        processOf(scope).parentPort.postMessage((error as Error).message)
      }
    })
    const { utilityProcess } = await started()
    const child = utilityProcess.fork(`${APP}/server.ts`)
    const [message] = await once(child, 'message')
    expect(message).toContain('List its source file under `electron.processes` in orivon.json')
  })
})

describe('the calls an app makes around its backend process, in its order', () => {
  it('forks beside main with piped output, posts before the backend listens, hears the replies, and kills it', async () => {
    // The process: it says it started, loads the backend by the path main left in the environment, and the backend
    // listens on the parent port only once it is up.
    scripts.set(BACKEND, () => ({
      default: {
        initApp: async (dev: boolean, scope: UtilityScope): Promise<void> => {
          await settle()
          const { parentPort } = processOf(scope)
          parentPort.on('message', ({ data }: { data: { id: number, name: string } }) => {
            parentPort.postMessage({ type: 'reply', id: data.id, result: `${data.name} done, dev ${String(dev)}` })
          })
          parentPort.postMessage({ type: 'connect' })
        }
      }
    }))
    scripts.set(SERVER, async (scope) => {
      const process = processOf(scope)
      process.stdout.write(`server started ${process.argv.slice(2).join(' ')}\n`)
      const bundle = await Promise.resolve().then(() => (scope.require as Require)(process.env.backendScript as string)) as { initApp: (dev: boolean, scope: UtilityScope) => Promise<void> }
      await bundle.initApp(false, scope)
    })
    const { utilityProcess, electron, main } = await started()
    const log: string[] = []

    // Main, in the continuation of `ready`.
    main.env.backendScript = `${APP}/build/backend/bundle.js`
    const server = utilityProcess.fork(`${MAIN_DIRNAME}/server.js`, ['--subprocess', electron.app.getVersion()], { stdio: 'pipe', env: { ...main.env } })
    log.push('fork returned')
    const output = (stream: unknown, name: string): void => {
      (stream as { on: (event: string, listener: (chunk: Uint8Array) => void) => void } | null)?.on('data', (chunk) => { log.push(`${name}: ${new TextDecoder().decode(chunk).trim()}`) })
    }
    output(server.stdout, 'stdout')
    output(server.stderr, 'stderr')
    server.on('spawn', () => { log.push('spawn') })
    server.on('message', (message: { type: string, id?: number, result?: string }) => { log.push(`message: ${message.type}${message.id === undefined ? '' : ` ${String(message.id)} ${String(message.result)}`}`) })
    const exited = once(server, 'exit').then(([code]) => { log.push(`exit ${String(code)}`) })
    // The page's first message, relayed by main before the backend listens.
    server.postMessage({ id: 1, name: 'load-prefs' })

    await vi.waitFor(() => { expect(log).toContain('message: reply 1 load-prefs done, dev false') })
    server.postMessage({ id: 2, name: 'sync' })
    await vi.waitFor(() => { expect(log).toContain('message: reply 2 sync done, dev false') })
    log.push(`kill ${String(server.kill())}`)
    await exited

    expect(log).toEqual([
      'fork returned',
      'spawn',
      'stdout: server started --subprocess 1.2.3',
      'message: connect',
      'message: reply 1 load-prefs done, dev false',
      'message: reply 2 sync done, dev false',
      'kill true',
      'exit 0'
    ])
  })
})
