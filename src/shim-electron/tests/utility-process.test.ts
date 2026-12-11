// `utilityProcess.fork`, against a launch the test keeps: what `fork` answers and when, what it hands the launch, and
// what the app hears of the process afterwards.

import { afterEach, describe, expect, it } from 'vitest'
import type { BootConfig } from '../boot-contract.js'
import type { RuntimeParts } from '../seams.js'
import {
  createUtilityProcess, listedProcesses, registerUtilityLaunch, utilityProcessModule,
  type UtilityEvents, type UtilityLaunch, type UtilityStart
} from '../utility-process.js'
import { composeParts, fakeEnv, manualTasks } from './support/seam-fakes.js'

const APP = '/orivon/app/.orivon/install/app'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {
    'server.ts': { url: 'orivon-electron/process-0.js', format: 'iife' },
    'build/backend/bundle.js': { url: 'orivon-electron/process-1.js', format: 'esm' }
  },
  processRuntime: 'orivon-electron/utility-process.js',
  dev: false,
  files: null,
  identity: { electron: '39.0.0', chrome: '142.0.0.0', identify: true },
  appPath: APP,
  mainDirname: `${APP}/build/main`
}

interface Launched {
  readonly start: UtilityStart
  readonly events: UtilityEvents
  readonly posted: Array<{ message: unknown, transfer: readonly unknown[] }>
  kills: number
}

/** A launch that starts nothing: it keeps what it was given, and the test plays the process through `events`. */
function fakeLaunch (): { launch: UtilityLaunch, launched: Launched[] } {
  const launched: Launched[] = []
  const launch: UtilityLaunch = (start, events) => {
    const entry: Launched = { start, events, posted: [], kills: 0 }
    launched.push(entry)
    return {
      stdout: start.stdout === 'pipe' ? { stream: 'stdout' } : null,
      stderr: start.stderr === 'pipe' ? { stream: 'stderr' } : null,
      postMessage: (message, transfer) => { entry.posted.push({ message, transfer }) },
      kill: () => { entry.kills++ }
    }
  }
  return { launch, launched }
}

function ready (config: BootConfig | null = CONFIG): RuntimeParts & { reported: unknown[] } {
  const env = fakeEnv(manualTasks(), [], {
    config,
    global: {
      location: { href: 'https://app.test/sub/index.html' } as Location,
      process: { versions: { node: '24.0.0' }, argv: [], execPath: '/orivon/app/electron', env: { HOME: '/orivon/app', UNSET: undefined }, platform: 'linux' }
    }
  })
  const parts = composeParts(env)
  parts.app.ready()
  return Object.assign(parts, { reported: env.reported })
}

afterEach(() => { registerUtilityLaunch(null) })

describe('fork', () => {
  it('answers the process at once, with nothing heard yet, and hands the launch what the Worker starts from', () => {
    const { launch, launched } = fakeLaunch()
    const utilityProcess = createUtilityProcess(ready(), () => launch)
    const heard: string[] = []

    const child = utilityProcess.fork(`${APP}/build/main/server.js`, ['--subprocess', '1.2.3'], { stdio: 'pipe', env: { MODE: 'test', DROPPED: undefined } })
    for (const event of ['spawn', 'message', 'exit']) child.on(event, () => { heard.push(event) })

    expect(heard).toEqual([])
    expect(child.pid).toBeUndefined()
    expect(launched).toHaveLength(1)
    expect(launched[0]!.start).toEqual({
      runtime: 'https://app.test/orivon-electron/utility-process.js',
      key: 'server.ts',
      entry: { url: 'https://app.test/orivon-electron/process-0.js', format: 'iife' },
      processes: {
        'server.ts': { url: 'https://app.test/orivon-electron/process-0.js', format: 'iife' },
        'build/backend/bundle.js': { url: 'https://app.test/orivon-electron/process-1.js', format: 'esm' }
      },
      appPath: APP,
      mainDirname: `${APP}/build/main`,
      identity: CONFIG.identity,
      argv: ['/orivon/app/electron', `${APP}/build/main/server.js`, '--subprocess', '1.2.3'],
      env: { MODE: 'test' },
      cwd: undefined,
      stdout: 'pipe',
      stderr: 'pipe',
      name: 'Node Utility Process'
    })
  })

  it('reports spawn with the pid, a message each way, then exit with the code, after which the pid and the streams are gone', () => {
    const { launch, launched } = fakeLaunch()
    const child = createUtilityProcess(ready(), () => launch).fork(`${APP}/server.ts`, [], { stdio: 'pipe' })
    const heard: unknown[] = []
    child.on('spawn', () => { heard.push(['spawn', child.pid]) })
    child.on('message', (message: unknown) => { heard.push(['message', message]) })
    child.on('exit', (code: number) => { heard.push(['exit', code, child.pid, child.stdout]) })
    const { events, posted } = launched[0]!
    expect(child.stdout).toEqual({ stream: 'stdout' })
    expect(child.stderr).toEqual({ stream: 'stderr' })

    events.spawn(41)
    const port = { a: 'port' }
    child.postMessage({ ask: 1 }, [port])
    child.postMessage('plain')
    events.message({ answer: 1 })
    events.exit({ code: 3, reason: 'exit' })

    expect(posted).toEqual([{ message: { ask: 1 }, transfer: [port] }, { message: 'plain', transfer: [] }])
    // The pid and the streams are still there while the `exit` listeners run, and gone once they have.
    expect(heard).toEqual([['spawn', 41], ['message', { answer: 1 }], ['exit', 3, 41, { stream: 'stdout' }]])
    expect(child.pid).toBeUndefined()
    expect(child.stdout).toBeNull()
    expect(child.stderr).toBeNull()
  })

  it('hands a message posted before spawn to the launch, which keeps it for the process, and drops one posted after exit', () => {
    const { launch, launched } = fakeLaunch()
    const child = createUtilityProcess(ready(), () => launch).fork(`${APP}/server.ts`)
    child.postMessage('early')
    expect(launched[0]!.posted).toEqual([{ message: 'early', transfer: [] }])
    launched[0]!.events.exit({ code: 0, reason: 'exit' })
    child.postMessage('late')
    expect(launched[0]!.posted).toHaveLength(1)
  })

  it('kills a process that has spawned and answers true; before spawn and after exit it answers false and does nothing', () => {
    const { launch, launched } = fakeLaunch()
    const child = createUtilityProcess(ready(), () => launch).fork(`${APP}/server.ts`)
    const entry = launched[0]!
    expect(child.kill()).toBe(false)
    expect(entry.kills).toBe(0)

    entry.events.spawn(7)
    expect(child.kill()).toBe(true)
    expect(entry.kills).toBe(1)

    const codes: number[] = []
    child.on('exit', (code: number) => { codes.push(code) })
    entry.events.exit({ code: 0, reason: 'killed' })
    expect(codes).toEqual([0])
    expect(child.kill()).toBe(false)
    expect(entry.kills).toBe(1)
  })

  it('gives stdout and stderr only where stdio asks for a pipe: inherit by default, one word for both, or one entry each', () => {
    const { launch, launched } = fakeLaunch()
    const utilityProcess = createUtilityProcess(ready(), () => launch)
    const modes = (stdio?: unknown): [string, string, boolean, boolean] => {
      const child = utilityProcess.fork(`${APP}/server.ts`, [], stdio === undefined ? {} : { stdio })
      const { start } = launched.at(-1)!
      return [start.stdout, start.stderr, child.stdout !== null, child.stderr !== null]
    }
    expect(modes()).toEqual(['inherit', 'inherit', false, false])
    expect(modes('ignore')).toEqual(['ignore', 'ignore', false, false])
    expect(modes('pipe')).toEqual(['pipe', 'pipe', true, true])
    expect(modes(['ignore', 'pipe', 'inherit'])).toEqual(['pipe', 'inherit', true, false])
    expect(modes(['ignore', 'ignore', 'pipe'])).toEqual(['ignore', 'pipe', false, true])
  })

  it('refuses a stdio Electron refuses, by name', () => {
    const { launch } = fakeLaunch()
    const utilityProcess = createUtilityProcess(ready(), () => launch)
    const refusal = (stdio: unknown): unknown => {
      try { utilityProcess.fork(`${APP}/server.ts`, [], { stdio }) } catch (error) { return [(error as { name: string }).name, (error as { reason: string }).reason, (error as Error).message] }
      return undefined
    }
    expect(refusal('overlapped')).toEqual(['ElectronShimError', 'invalid-usage', 'stdio must be of the following values: inherit, pipe, ignore'])
    expect(refusal(['pipe', 'pipe', 'pipe'])).toEqual(['ElectronShimError', 'invalid-usage', 'stdin value other than ignore is not supported.'])
    expect(refusal(['ignore', 'pipe'])).toEqual(['ElectronShimError', 'invalid-usage', 'configuration missing for stdin, stdout or stderr.'])
  })

  it('gives the process main\'s environment unless one is given, and takes options in the place of the arguments', () => {
    const { launch, launched } = fakeLaunch()
    const utilityProcess = createUtilityProcess(ready(), () => launch)
    utilityProcess.fork(`${APP}/server.ts`)
    expect(launched[0]!.start.env).toEqual({ HOME: '/orivon/app' })
    expect(launched[0]!.start.argv).toEqual(['/orivon/app/electron', `${APP}/server.ts`])

    utilityProcess.fork(`${APP}/server.ts`, { env: { ONLY: 1 }, cwd: '/orivon/app/data', serviceName: 'backend' } as never)
    expect(launched[1]!.start.env).toEqual({ ONLY: '1' })
    expect(launched[1]!.start.cwd).toBe('/orivon/app/data')
    expect(launched[1]!.start.name).toBe('backend')
  })

  it('hands an error a listener throws to the runtime, and goes on', () => {
    const { launch, launched } = fakeLaunch()
    const parts = ready()
    const child = createUtilityProcess(parts, () => launch).fork(`${APP}/server.ts`)
    const failure = new Error('listener')
    child.on('message', () => { throw failure })
    const codes: number[] = []
    child.on('exit', (code: number) => { codes.push(code) })

    launched[0]!.events.message('one')
    launched[0]!.events.exit({ code: 0, reason: 'exit' })
    expect(parts.reported).toEqual([failure])
    expect(codes).toEqual([0])
  })

  it('tells the app of a process that ended badly, and of one that never started, and reports why it did not start', () => {
    const { launch, launched } = fakeLaunch()
    const parts = ready()
    const gone: unknown[] = []
    parts.app.app.on('child-process-gone', (_event: unknown, details: unknown) => { gone.push(details) })
    const utilityProcess = createUtilityProcess(parts, () => launch)

    utilityProcess.fork(`${APP}/server.ts`, [], { serviceName: 'backend' })
    launched[0]!.events.exit({ code: 1, reason: 'exit' })
    utilityProcess.fork(`${APP}/server.ts`)
    launched[1]!.events.exit({ code: 0, reason: 'exit' })
    utilityProcess.fork(`${APP}/server.ts`)
    launched[2]!.events.exit({ code: 0, reason: 'killed' })
    const failure = new Error('the Worker did not load')
    const failed = utilityProcess.fork(`${APP}/server.ts`)
    const codes: number[] = []
    failed.on('exit', (code: number) => { codes.push(code) })
    launched[3]!.events.exit({ code: 1, reason: 'launch-failed', error: failure })

    expect(gone).toEqual([
      { type: 'Utility', reason: 'abnormal-exit', exitCode: 1, serviceName: 'node.mojom.NodeService', name: 'backend' },
      { type: 'Utility', reason: 'launch-failed', exitCode: 1, serviceName: 'node.mojom.NodeService', name: 'Node Utility Process' }
    ])
    expect(codes).toEqual([1])
    expect(parts.reported).toEqual([failure])
  })
})

describe('a path fork cannot start', () => {
  const refusal = (run: () => unknown): { name: string, reason: string, api: string, message: string } | undefined => {
    try { run() } catch (error) { return error as { name: string, reason: string, api: string, message: string } }
    return undefined
  }

  it('throws by name for a file that is not listed, and says where to list it', () => {
    const { launch, launched } = fakeLaunch()
    const error = refusal(() => createUtilityProcess(ready(), () => launch).fork(`${APP}/build/main/other.js`))
    expect(error).toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage', api: 'utilityProcess.fork' })
    expect(error!.message).toContain(`${APP}/build/main/other.js`)
    expect(error!.message).toContain('server.ts, build/backend/bundle.js')
    expect(error!.message).toContain('List its source file under `electron.processes` in orivon.json')
    expect(launched).toEqual([])
  })

  it('throws Electron\'s own sentences for no path and for a fork before the app is ready', () => {
    const { launch } = fakeLaunch()
    expect(refusal(() => createUtilityProcess(ready(), () => launch).fork(''))).toMatchObject({ reason: 'invalid-usage', message: 'Missing UtilityProcess entry script.' })

    const early = composeParts(fakeEnv(manualTasks(), [], { config: CONFIG }))
    expect(refusal(() => createUtilityProcess(early, () => launch).fork(`${APP}/server.ts`))).toMatchObject({ reason: 'not-ready', message: 'utilityProcess cannot be created before app is ready.' })
  })

  it('throws Electron\'s own sentences for an option of the wrong kind', () => {
    const { launch, launched } = fakeLaunch()
    const fork = (options: object): unknown => refusal(() => createUtilityProcess(ready(), () => launch).fork(`${APP}/server.ts`, [], options as never))
    expect(fork({ serviceName: 7 })).toMatchObject({ reason: 'invalid-usage', message: 'serviceName must be a string.' })
    expect(fork({ cwd: 7 })).toMatchObject({ reason: 'invalid-usage', message: 'cwd path must be a string.' })
    expect(fork({ execArgv: '--inspect' })).toMatchObject({ reason: 'invalid-usage', message: 'execArgv must be an array of strings.' })
    expect(launched).toEqual([])
  })

  it('throws by name where no build listed a process, where the build placed no Worker script, and where nothing can start a Worker', () => {
    const { launch } = fakeLaunch()
    expect(refusal(() => createUtilityProcess(ready(null), () => launch).fork(`${APP}/server.ts`))).toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage' })
    const { processRuntime: _left, ...bare } = CONFIG
    expect(refusal(() => createUtilityProcess(ready(bare), () => launch).fork(`${APP}/server.ts`))!.message).toContain('processRuntime')
    expect(refusal(() => createUtilityProcess(ready(), () => null).fork(`${APP}/server.ts`))).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented' })
  })
})

describe('listedProcesses', () => {
  const listed = (path: string, processes: string[] = Object.keys(CONFIG.processes)): string[] =>
    listedProcesses({ appPath: APP, mainDirname: `${APP}/build/main`, processes: Object.fromEntries(processes.map((key) => [key, { url: 'x.js', format: 'iife' as const }])) }, path)

  it('finds a file under the app path by the path it is listed with, whatever script extension either has', () => {
    expect(listed(`${APP}/server.ts`)).toEqual(['server.ts'])
    expect(listed(`${APP}/server.js`)).toEqual(['server.ts'])
    expect(listed(`${APP}/build/backend/bundle.js`)).toEqual(['build/backend/bundle.js'])
    expect(listed(`${APP}/build/backend/../backend//bundle.js`)).toEqual(['build/backend/bundle.js'])
    expect(listed('build/backend/bundle.js')).toEqual(['build/backend/bundle.js'])
    expect(listed(`${APP}/build/backend/bundle.json`)).toEqual([])
  })

  it('finds a file main computes beside itself by the listed source of that name, in whichever folder the source is', () => {
    expect(listed(`${APP}/build/main/server.js`)).toEqual(['server.ts'])
    expect(listed(`${APP}/build/main/workers/sync.js`, ['src/workers/sync.ts', 'server.ts'])).toEqual(['src/workers/sync.ts'])
    expect(listed(`${APP}/build/main/sync.js`, ['src/a/sync.ts', 'src/b/sync.ts'])).toEqual(['src/a/sync.ts', 'src/b/sync.ts'])
    expect(listed(`${APP}/build/main/async.js`, ['src/sync.ts'])).toEqual([])
  })

  it('finds nothing outside the app path', () => {
    expect(listed('/orivon/app/server.ts')).toEqual([])
    expect(listed('/tmp/server.js')).toEqual([])
  })
})

describe('the module', () => {
  it('adds utilityProcess to electron: fork over the registered launch, and any other name a function that throws by that name', () => {
    const { launch, launched } = fakeLaunch()
    registerUtilityLaunch(launch)
    const { utilityProcess } = utilityProcessModule(ready()) as { utilityProcess: { fork: (path: string) => { pid: unknown }, other: () => unknown } }

    expect(utilityProcess.fork(`${APP}/server.ts`).pid).toBeUndefined()
    expect(launched).toHaveLength(1)
    expect(() => utilityProcess.other()).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'utilityProcess.other' }))
  })

  it('throws by name while no launch is registered', () => {
    const { utilityProcess } = utilityProcessModule(ready()) as { utilityProcess: { fork: (path: string) => unknown } }
    expect(() => utilityProcess.fork(`${APP}/server.ts`)).toThrow(expect.objectContaining({ name: 'ElectronShimError', reason: 'unimplemented', api: 'utilityProcess.fork' }))
  })
})
