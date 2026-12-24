// What Electron does where its type file does not say, measured and committed: runs the cases of
// src/shim-electron/tests/facts/*.cjs in a real Electron and writes scripts/data/electron-facts.json, which the tests
// read. Electron is no dependency here, so ORIVON_ELECTRON names the folder of an installed `electron` package:
//
//   ORIVON_ELECTRON=<folder of the package> node scripts/record-electron-facts.ts [case...]
//
// With no case named, every case is recorded anew; otherwise the named ones are, and the rest are kept. A case opens
// real windows: run it under a virtual display (`xvfb-run`) where none should appear. electron-facts-main.cjs says
// what a case is.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const CASES_DIR = fileURLToPath(new URL('../src/shim-electron/tests/facts/', import.meta.url))
export const FACTS_FILE = fileURLToPath(new URL('./data/electron-facts.json', import.meta.url))
const MAIN = fileURLToPath(new URL('./electron-facts-main.cjs', import.meta.url))

export interface ElectronFacts {
  /** The version and platform the facts were recorded on. */
  readonly electron: string
  readonly platform: string
  /** What each case answered, by the case's file name. */
  readonly facts: Readonly<Record<string, unknown>>
}

export function caseNames (directory: string = CASES_DIR): string[] {
  return readdirSync(directory).filter((file) => file.endsWith('.cjs')).map((file) => file.slice(0, -4)).sort()
}

/** `previous`'s answers with `recorded`'s over them, in the order of `names`; a case that is gone is left out. */
export function mergeFacts (previous: ElectronFacts | undefined, recorded: ElectronFacts, names: readonly string[]): ElectronFacts {
  const all = { ...previous?.facts, ...recorded.facts }
  const facts = Object.fromEntries(names.filter((name) => Object.hasOwn(all, name)).map((name) => [name, all[name]]))
  return { electron: recorded.electron, platform: recorded.platform, facts }
}

/** What a recording writes for the folder a case ran in, so that the committed facts name no folder of the computer that recorded them. */
const NEUTRAL = '/tmp/electron-facts'

/** `text` with every path at or below `scratch` written below `NEUTRAL`. */
export function neutralPaths (text: string, scratch: string): string {
  return text.replaceAll(scratch, NEUTRAL)
}

/** The executable of the package in `folder`, which its `path.txt` names. */
function executableIn (folder: string): string {
  return join(folder, 'dist', readFileSync(join(folder, 'path.txt'), 'utf8').trim())
}

function record (executable: string, name: string): { electron: string, platform: string, value: unknown } {
  // By its real path, which is how a case that asks gets it back.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'electron-facts-')))
  try {
    const out = join(scratch, 'fact.json')
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    // A home of its own: a case may write into what the person's home holds, such as their certificate store.
    const home = join(scratch, 'home')
    Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'), ORIVON_FACTS_HOME: home })
    for (const each of [env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME]) mkdirSync(each as string, { recursive: true })
    // A case's own temporary folders are made inside, so they are named as the rest is.
    env.TMPDIR = join(scratch, 'tmp')
    mkdirSync(env.TMPDIR)
    // No name resolves, so a case reaches only what it serves on 127.0.0.1.
    const local = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--disable-background-networking', '--disable-component-update']
    const args = [`--user-data-dir=${join(scratch, 'profile')}`, ...local, MAIN, join(CASES_DIR, `${name}.cjs`), out]
    const run = spawnSync(executable, args, { env, stdio: 'inherit', timeout: 90_000 })
    if (run.status !== 0 || !existsSync(out)) throw new Error(`record-electron-facts: case ${name} failed (${String(run.error?.message ?? run.status ?? run.signal)})`)
    return JSON.parse(neutralPaths(readFileSync(out, 'utf8'), scratch)) as { electron: string, platform: string, value: unknown }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export function main (args: readonly string[]): number {
  const folder = process.env.ORIVON_ELECTRON
  const names = caseNames()
  const unknown = args.filter((arg) => !names.includes(arg))
  if (folder === undefined || unknown.length > 0) {
    process.stderr.write(folder === undefined
      ? 'record-electron-facts: ORIVON_ELECTRON must name the folder of an installed electron package\n'
      : `record-electron-facts: no case ${unknown.join(', ')}\n`)
    return 2
  }
  const previous = args.length > 0 && existsSync(FACTS_FILE) ? JSON.parse(readFileSync(FACTS_FILE, 'utf8')) as ElectronFacts : undefined
  const executable = executableIn(folder)
  const facts: Record<string, unknown> = {}
  let from = { electron: '', platform: '' }
  for (const name of args.length > 0 ? args : names) {
    const { value, ...version } = record(executable, name)
    facts[name] = value
    from = version
  }
  writeFileSync(FACTS_FILE, `${JSON.stringify(mergeFacts(previous, { ...from, facts }, names), null, 2)}\n`)
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2))
