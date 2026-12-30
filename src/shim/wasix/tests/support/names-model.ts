// Runs fixtures/names-model.c: on this computer's Linux, where NAMES_MODEL names the program as Linux's own compiler builds it, and here, over files the site ships.

import { execFile } from 'node:child_process'
import { chmodSync, chownSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { vi } from 'vitest'
import type { Orivon } from '../../../../contracts/capability-api.js'
import { SHIPPED_MS } from '../../kernel/programs/format.js'
import { fakeLocks } from './fake-locks.js'
import { fixture } from './fixture.js'

const FILES = ['m/a/index.js', 'm/a/package.json', 'm/a/lib/x.js', 'm/a/lib/y.js', 'm/b/b.js', 'm/b/Case.js']
const textOf = (file: string): string => `content of ${file}\n`
const NOBODY = 65534

/** One program and its child, or two programs that only files join: `ways` says by how many of the ways they hand the turn on. */
export interface Model { readonly seed: string, readonly turns: number, readonly ways?: number | undefined }
const argsOf = ({ seed, turns, ways }: Model): string[][] => ways === undefined ? [[seed, String(turns)]] : [0, 1].map((me) => [seed, String(turns), `files:${String(me)}:${String(ways)}`])
const logs = (root: string): string => readFileSync(join(root, 'log.0'), 'latin1') + readFileSync(join(root, 'log.1'), 'latin1')

/** What Linux answers, to a user that a mode can refuse. What the site ships is another user's there too, which takes root to make. */
export async function onLinux (program: string, model: Model): Promise<string> {
  // A folder of its own inside that: a link the program moves up may lead out of the folder it works in.
  const above = mkdtempSync(join(tmpdir(), 'orivon-names-linux-'))
  const root = join(above, 'w')
  try {
    const asRoot = process.getuid?.() === 0
    for (const file of FILES) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), textOf(file)); utimesSync(join(root, file), SHIPPED_MS / 1000, SHIPPED_MS / 1000) }
    if (asRoot) for (const each of ['..', '.', 'm', 'm/a', 'm/b', 'm/a/lib']) chownSync(join(root, each), NOBODY, NOBODY)
    await Promise.all(argsOf(model).map(async (args) => await promisify(execFile)(program, args, { cwd: root, ...(asRoot ? { uid: NOBODY, gid: NOBODY } : {}) })))
    // The one errno the program writes as a number, EPERM, has another in WASI.
    return logs(root).replace(/ e1$/gm, ' e63')
  } finally { rmSync(above, { recursive: true }) }
}

export interface Here {
  /** One by one, or in shared memory, as an archive's are: a thread then looks for all of them by itself (shipped-names.ts); else it is told of a folder at a time. */
  readonly lie: 'one by one' | 'in shared memory'
  readonly guestSource: string
}
export interface Ran { readonly log: string, readonly asked: number, readonly looks: number, readonly results: ReadonlyArray<{ readonly code: number | null, readonly stdout: string, readonly stderr: string }> }

export async function here (model: Model, { lie, guestSource }: Here): Promise<Ran> {
  const dir = mkdtempSync(join(tmpdir(), 'orivon-names-model-'))
  const within = lie === 'one by one' ? '.' : 'w'
  mkdirSync(join(dir, within), { recursive: true })
  const counted = new Map<string, number>()
  try {
    const locks = fakeLocks().manager
    const programs = await Promise.all(argsOf(model).map(async (args) => {
      // A realm of its own, as every kernel has: what one run set of a file is remembered in it.
      const { servedFilesFs, runProgram } = await realm()
      const archive = new Uint8Array(new SharedArrayBuffer(1 << 16))
      let end = 0
      const shipped = FILES.map((path) => {
        const bytes = new TextEncoder().encode(textOf(path))
        if (within === '.') return { path, bytes }
        archive.set(bytes, end)
        return { path: `${within}/${path}`, bytes: archive.subarray(end, end += bytes.length) }
      })
      return async () => await runProgram(fixture('names-model'), {
        guestSource, dir, net: false, locks, over: (fs: Orivon['fs']): Orivon['fs'] => servedFilesFs(fs, shipped, within) as never, ...(within === '.' ? {} : { env: ['AT=/orivon/app/w'] }),
        counted: (name) => { counted.set(name, (counted.get(name) ?? 0) + 1) }, args: ['names-model', ...args]
      })
    }))
    const results = await Promise.all(programs.map(async (run) => await run()))
    const log = results.every(({ code }) => code === 0) ? logs(join(dir, within)) : ''
    return { log, results, asked: counted.get('syscall 291') ?? 0, looks: log.match(/ (?:l?stat|same|empty|from) /g)?.length ?? 0 }
  } finally {
    chmodSync(dir, 0o755)
    rmSync(dir, { recursive: true, force: true })
  }
}

let making: Promise<unknown> = Promise.resolve()
/** Modules of its own, one realm after the other: they are loaded as they are asked for. */
async function realm () {
  const made = making.then(async () => {
    vi.resetModules()
    const [{ servedFilesFs }, { runProgram }] = await Promise.all([import('../../../worker/served-files-fs.js'), import('./run-program.js')])
    return { servedFilesFs, runProgram }
  })
  making = made
  return await made
}

/** The first line that differs says more than two sums: that one, the one before and the three after it, of `log`, and of `linux`. */
export function difference (log: string, linux: string): { readonly here: readonly string[], readonly linux: readonly string[] } {
  const [ours, theirs] = [log.split('\n'), linux.split('\n')]
  const at = ours.findIndex((line, n) => line !== theirs[n])
  const from = at === -1 && ours.length === theirs.length ? undefined : Math.max(0, at - 1)
  return from === undefined ? { here: [], linux: [] } : { here: ours.slice(from, from + 5), linux: theirs.slice(from, from + 5) }
}
