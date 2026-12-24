// A program started in a folder the person picked (fixtures/linux-picked.c), its calls crossing to the page's side and
// judged by what is on the disk after.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerPickedDirectory } from '../../../shim-electron/picked-paths.js'
import { directoryHandle } from '../../../shim-electron/tests/support/disk-handles.js'
import { createPickedServer, type PickedServer } from '../../child-process/picked-serve.js'
import { createPickedChannel } from '../../worker/picked-client.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

let folder = ''
let server: PickedServer
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'picked-program-'))
  writeFileSync(join(folder, 'notes.txt'), 'notes')
})
afterEach(() => { vi.unstubAllGlobals(); server.dispose(); rmSync(folder, { recursive: true, force: true }) })

const run = async (name: string): Promise<RunResult> => await runIn(fixture('linux-picked'), ['linux-picked.wasm', name])

const runIn = async (program: Uint8Array, args: string[], more: Pick<RunOptions, 'stdout'> = {}): Promise<RunResult> => {
  const cwd = registerPickedDirectory(directoryHandle(folder))
  const channel = createPickedChannel((call) => { server.receive(structuredClone(call)) })
  server = createPickedServer((reply) => { channel.receive(structuredClone(reply)) })
  return await runProgram(program, {
    guestSource,
    args,
    ...more,
    files: { 'own.txt': 'own' },
    cwd,
    over: (own) => channel.fs(own) as typeof own
  })
}

describe('a program in a folder the person picked', () => {
  // Under Windows the page's rename waits its turn, as the program's that asks for it does.
  it.each(['Linux x86_64', 'Win32'])('works in it as on a disk that holds no modes, links or attributes: %s', async (platform) => {
    vi.stubGlobal('navigator', { locks: navigator.locks, platform })
    mkdirSync(join(folder, 'there'))
    const result = await run('work')
    expect(result).toEqual({ code: 0, signal: null, stderr: "orivon: a shared mapping of a file is a copy here: other programs see its changes at msync, not at once, and it does not see theirs\n", stdout: `notes.txt: notes
mkdir: 0
append: 2
made/new.txt: newer
rmdir with a file: ENOTEMPTY
rename: 0
made: kept.txt
rename over: 0
made/kept.txt: over
rename to the app's files: EXDEV
rename into the pick: EXDEV
link: EPERM
link to the app's files: EXDEV
symlink: EPERM
mkfifo: EPERM
chmod to what it is: 0
chmod +x: EPERM
chown to self: 0
xattr: EOPNOTSUPP
utime: 0
stat: 0
mtime kept: 1, mode 644
another disk: 1, one disk: 1
flock: 0
fcntl lock: 0
msync: 0
notes.txt: NOTES
statfs: 0
vfat: 1
tmpfile: EOPNOTSUPP
bind: EPERM
unlink: 0
rmdir: 0
.: notes.txt there
getcwd under picked: 1
` })
    // On the disk: what the program left and nothing else, none of the host's own files among it.
    expect(readdirSync(folder).sort()).toEqual(['notes.txt', 'there'])
    expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('NOTES')
  })

  it('sees what another program of the computer writes there while it runs, size and listing with it', async () => {
    const dash = new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url))))
    let printed = ''
    let written = false
    // Written once the program has read and listed what was there, and seen by it without its being told.
    await runIn(dash, ['sh', '-c', 'cat notes.txt; echo; ls; echo read; until [ -e added.txt ]; do sleep 1; done; cat notes.txt; echo; ls; wc -c < notes.txt'], {
      stdout: (data) => {
        printed += new TextDecoder().decode(data)
        if (written || !printed.includes('read\n')) return
        written = true
        writeFileSync(join(folder, 'notes.txt'), 'notes, edited outside')
        writeFileSync(join(folder, 'added.txt'), '')
      }
    })
    expect(printed).toBe('notes\nnotes.txt\nread\nnotes, edited outside\nadded.txt\nnotes.txt\n21\n')
  })

  it('cannot leave it for anything but what a program may reach by name, and cannot move or remove it', async () => {
    const result = await run('edges')
    expect(result.stdout).toContain('/proc/self/cwd: 1\nremove the pick: EBUSY\nmove the pick: EXDEV\nopenat up and out: 0\nopenat up: ENOENT\n')
    // Above a pick is the list of this page's picks, where nothing is made.
    expect(result.stdout).toMatch(/\n\.:( [0-9a-f]{24})+\nmkdir in the list: EACCES\n$/)
    expect(readdirSync(folder)).toEqual(['notes.txt'])
  })
})
