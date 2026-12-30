// The page's half of an Electron utility process: a Worker of the page that runs the script a build placed for it
// (utility-worker.ts), which runs a listed file of the app. It stands on what `fork` and a thread stand on:
// `ChildProcess` for the Worker's life, its output and its end, and spawn.ts's `launchChild` for the Worker's
// `orivon` and its start. Like a thread it always starts in the page itself, never through the app's child host: a
// utility process ends with main, and main is the page.
//
// The Worker starts from a `blob:` script whose one statement loads the site's script, as every other child starts
// from a blob (../worker/launch.ts). A Worker started from an address of the site answers to the headers the host
// sent with that one file: a cross-origin isolated page may start a Worker only from a response that carries an
// embedder policy of its own, which a host that serves the built folder as plain files does not send. A blob takes
// the page's policies, so the process is isolated where the page is, and the site's script is then a script the
// Worker loads, which the served CSP allows (`worker-src 'self' blob:`, `script-src 'self'`). The process still has
// the address of the site's script for its own (utility-address.ts).
//
// `utilityProcess.fork` itself is `src/shim-electron/utility-process.ts`, which may not import this folder: the
// script that carries both hands it `launchUtilityProcess` through `registerUtilityLaunch`. Nothing of the
// `child_process` module imports this file.
//
// Two channels. What the process says, its output and its end travel the Worker's own, in the order sent, so a
// message posted just before `process.exit` arrives before `exit`. What the parent posts travels a `MessageChannel`
// of its own, whose far end the process starts reading at its first `message` listener: until then the port keeps
// the messages, so one posted straight after `fork` waits for a process that listens late.

import { MessagePortMain } from '../../shim-electron/ipc.js'
import type { UtilityEnd, UtilityLaunch } from '../../shim-electron/utility-process.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import type { HostChildStart } from '../worker/host-protocol.js'
import type { ToWorker } from '../worker/protocol.js'
import { ChildProcess } from './child.js'
import { launchChild } from './spawn.js'
import type { UtilityProcessStart } from './utility-runtime.js'

/** Makes the Worker that runs the site's script at `url`: a classic one for a process built as a classic script, a module one for an ES module. */
export type CreateUtilityWorker = (url: string, options: { type: 'classic' | 'module', name: string }) => Worker

/** What the Worker of a process starts from: the one statement that loads the site's script. A module Worker has no `importScripts`, and only it may `import`. */
export function startScript (url: string, type: 'classic' | 'module'): string {
  return type === 'module' ? `import ${JSON.stringify(url)}\n` : `importScripts(${JSON.stringify(url)})\n`
}

/** The `blob:` address of each start script made, by its text: one for an address and a kind, however many processes start from it. */
const startAddresses = new Map<string, string>()

/** The page's own Worker of a process. */
function startWorker (url: string, options: { type: 'classic' | 'module', name: string }): Worker {
  const text = startScript(url, options.type)
  let address = startAddresses.get(text)
  if (address === undefined) {
    address = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
    startAddresses.set(text, address)
  }
  return new Worker(address, options)
}

/** The launch over `createWorker`: the page's own `Worker`, or a test's. */
export function createUtilityLaunch (createWorker: CreateUtilityWorker = startWorker): UtilityLaunch {
  return (start, events) => {
    const child = new ChildProcess({ spawnfile: start.argv[1] ?? start.key, spawnargs: start.argv, stdio: ['ignore', start.stdout, start.stderr], ipc: false, hears: true, serialization: 'advanced', script: start.runtime })
    const channel = new MessageChannel()
    // As main holds a port: its `postMessage` sends a `MessagePortMain` of the transfer list as the port it wraps.
    const port = new MessagePortMain(channel.port1)
    let killed = false
    let ended = false
    let failure: unknown
    const end = (code: number, reason: UtilityEnd['reason']): void => {
      if (ended) return
      ended = true
      channel.port1.close()
      events.exit(reason === 'launch-failed' ? { code, reason, error: failure } : { code, reason })
    }
    child.once('spawn', () => { events.spawn(child.pid as number) })
    child.on('message', (message: unknown) => { events.message(message) })
    child.on('error', (error: unknown) => { failure = error })
    // A Worker that broke after it started ends with a signal and no code, which is an end with 1 here.
    child.once('exit', (code: number | null) => { end(killed ? 0 : code ?? 1, killed ? 'killed' : 'exit') })
    // A start that never got going ends with `error` and `close`, and no `exit`.
    child.once('close', () => { end(1, 'launch-failed') })

    const cwd = start.cwd ?? (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.() ?? VIRTUAL_ROOT
    const message: Omit<UtilityProcessStart, 'orivon'> = { ...start, type: 'utility', cwd, port: channel.port2 }
    // The host branch of `launchChild`, the one reader of its third argument, never runs for a child that starts in the page.
    void launchChild(
      child, start.name, message as unknown as HostChildStart, () => message as unknown as Omit<ToWorker, 'orivon'>, [channel.port2], false,
      (name) => createWorker(start.runtime, { type: start.entry.format === 'esm' ? 'module' : 'classic', name })
    )

    return {
      stdout: child.stdout,
      stderr: child.stderr,
      postMessage: (value, transfer) => { port.postMessage(value, transfer) },
      kill: () => { if (child.kill()) killed = true }
    }
  }
}

/** What the script that carries the Electron runtime registers: `registerUtilityLaunch(launchUtilityProcess)`. */
export const launchUtilityProcess: UtilityLaunch = createUtilityLaunch()
