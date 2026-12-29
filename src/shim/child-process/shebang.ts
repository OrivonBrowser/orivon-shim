// A script started by its path, or found on PATH in the app's folders: `spawn('./cli.js')`, an npm package's bin. Its
// first line names what runs it, as the kernel reads it: `#!/usr/bin/env node`, `#!/bin/sh`, or one of the shell's
// utilities. The shim keeps no file modes, so a script needs no executable bit. An interpreter that is not installed is
// `ENOENT`, as it is for Node. A script the site serves and the app's folder lacks is looked up by its path only.

import { resolve } from 'path/posix'
import fsp from '../fs/promises.js'
import { programsSet } from '../programs.js'
import { systemEntry } from '../system-programs.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { broughtFile } from './in-page.js'
import { isNodePath } from './node-program.js'
import { programUrls } from './program.js'
import { type SetCommand, setCommand } from './set-program.js'
import { shellStart, utilityStart, type ShellStart } from './shell.js'

export type ScriptRun =
  /** Its interpreter is a program the page has set. */
  | { readonly set: SetCommand }
  | { readonly node: readonly string[] }
  | { readonly shell: ShellStart }
  | { readonly missing: true }

/** What is searched when an environment names no PATH, as execvp does: the system's folders, never the working one. */
const DEFAULT_PATH = '/usr/local/bin:/usr/bin:/bin'

/** The kernel reads no more of the line than this. */
const LINE_LIMIT = 256

interface Script {
  /** Where the script is, as the program that runs it is handed it. */
  readonly path: string
  readonly head: string
  /** The whole text, for a script the folder does not hold. */
  readonly served?: string
}

const inApp = (path: string): boolean => path === VIRTUAL_ROOT || path.startsWith(`${VIRTUAL_ROOT}/`)

async function inFolder (path: string): Promise<Script | undefined> {
  let handle: Awaited<ReturnType<typeof fsp.open>>
  try {
    handle = await fsp.open(path, 'r')
  } catch {
    return undefined
  }
  try {
    const bytes = new Uint8Array(LINE_LIMIT)
    const { bytesRead } = await handle.read(bytes, 0, LINE_LIMIT, 0)
    const head = new TextDecoder().decode(bytes.subarray(0, bytesRead))
    return head.startsWith('#!') ? { path, head } : undefined
  } catch {
    return undefined
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Scripts the site serves, by URL: an app's files are fixed for its pinned version. */
const served = new Map<string, Promise<string | undefined>>()

async function fromSite (path: string): Promise<Script | undefined> {
  if (path.endsWith('.wasm')) return undefined
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin
  if (origin === undefined) return undefined
  const [url] = programUrls(inApp(path) ? path.slice(VIRTUAL_ROOT.length) : path, origin)
  if (url === undefined) return undefined
  let text = served.get(url)
  if (text === undefined) {
    text = fetch(url).then(async (response) => {
      if (!response.ok) return undefined
      const body = await response.text()
      return body.startsWith('#!') ? body : undefined
    }).catch(() => { served.delete(url); return undefined })
    served.set(url, text)
  }
  const body = await text
  return body === undefined ? undefined : { path, head: body.slice(0, LINE_LIMIT), served: body }
}

/** A script among the files of a program the page has set (`npm` beside `node`): the program finds it at the same path. Fails where the site does not serve the listed file. */
async function ofPrograms (path: string): Promise<Script | undefined> {
  for (const { inPage } of programsSet()) {
    const bytes = await broughtFile(inPage, path)
    if (bytes === undefined) continue
    const head = new TextDecoder().decode(bytes.slice(0, LINE_LIMIT))
    // The built-in shell reads the app's own folder, which does not hold it.
    return head.startsWith('#!') ? { path, head, served: new TextDecoder().decode(bytes.slice()) } : undefined
  }
  return undefined
}

async function findScript (command: string, cwd: string, env: Readonly<Record<string, string>>): Promise<Script | undefined> {
  if (command.includes('/')) {
    const path = resolve(cwd, command)
    return (systemEntry(path) === undefined ? await inFolder(path) : undefined) ?? await ofPrograms(path) ?? (systemEntry(path) === undefined ? await fromSite(path) : undefined)
  }
  for (const folder of (env['PATH'] ?? DEFAULT_PATH).split(':')) {
    const path = resolve(cwd, folder === '' ? '.' : folder, command)
    // Only the app's own folders are searched: the system's hold the programs the shim runs itself.
    const script = (inApp(path) ? await inFolder(path) : undefined) ?? await ofPrograms(path)
    if (script !== undefined) return script
  }
  return env['PATH'] === undefined ? await ofPrograms(`/usr/bin/${command}`) : undefined
}

function interpreterOf (head: string): { name: string, args: string[] } {
  const line = head.slice(2, head.indexOf('\n') === -1 ? head.length : head.indexOf('\n')).trim()
  let words = line.split(/[ \t]+/)
  let name = words.shift() ?? ''
  if (name === '/usr/bin/env' || name === '/bin/env') {
    words = words.filter((word) => word !== '-S' && !/^[A-Za-z_]\w*=/.test(word))
    name = words.shift() ?? ''
  }
  return { name, args: words }
}

/** How `command` runs when it is a script, or `undefined` when it is not one. */
export async function scriptRun (command: string, args: readonly string[], cwd: string | undefined, env: Readonly<Record<string, string>>): Promise<ScriptRun | undefined> {
  const process = (globalThis as { process?: { cwd?: () => string } }).process
  const current = process?.cwd?.()
  const base = current !== undefined && inApp(current) ? current : VIRTUAL_ROOT
  const script = await findScript(command, resolve(base, cwd ?? '.'), env)
  if (script === undefined) return undefined
  const interpreter = interpreterOf(script.head)
  const name = interpreter.name.slice(interpreter.name.lastIndexOf('/') + 1)
  const set = setCommand(interpreter.name, [...interpreter.args, script.path, ...args])
  if (set !== undefined) return { set }
  if (isNodePath(interpreter.name) || isNodePath(name)) return { node: [...interpreter.args, script.path, ...args] }
  // What is left must be one of the system's programs, by name or by the path it is kept at.
  const installed = !interpreter.name.includes('/') || systemEntry(interpreter.name)?.kind === 'program'
  if (installed && /^(sh|bash|dash)$/.test(name)) {
    const tail = script.served === undefined ? [script.path, ...args] : ['-c', script.served, script.path, ...args]
    return { shell: shellStart(`/bin/${name}`, [...interpreter.args, ...tail], false) as ShellStart }
  }
  const utility = installed && script.served === undefined ? utilityStart(name, [...interpreter.args, script.path, ...args], name) : undefined
  return utility === undefined ? { missing: true } : { shell: utility }
}
