// `/proc/<pid>`: the folder of one process of the family.

import { inodeFor } from '../../../../../wasi/fds.js'
import { Inotify } from '../../../events/inotify.js'
import { SignalFile } from '../../../events/signal-file.js'
import { TimerFile } from '../../../events/timer-file.js'
import { EVENTS, IN } from '../../../events/masks.js'
import { bytesHeld } from '../../../../memory-size.js'
import type { KernelProcess, KernelThread } from '../../../process.js'
import { argumentBytes } from '../../../programs/arguments.js'
import { mappingsFor } from '../../../shared/mappings.js'
import type { Kernel, OpenFile, Process } from '../../../types.js'
import { DirectoryFile } from '../../directory.js'
import { FILES_DEVICE } from '../../filestat.js'
import { fail } from '../../errno.js'
import { Positioned, Right } from '../../positioned.js'
import { openProgram, programPath } from '../../started-from.js'
import { vfsFor } from '../../index.js'
import { machineOf } from '../machine.js'
import { openedPath } from '../opened.js'
import { anonymousInode } from '../../../anonymous.js'
import { file, folder, lines, link, text, type Asker, type MadeDirectory, type MadeNode } from '../node.js'
import { factsOf, statLine, statmLine } from './facts.js'
import { mountinfoText, mountsText, mountstatsText } from './mounts.js'
import { netFolder } from './net.js'
import { limitsText, mapsText, smapsText, statusText } from './status.js'

const NAMESPACES = ['cgroup', 'ipc', 'mnt', 'net', 'pid', 'pid_for_children', 'time', 'time_for_children', 'user', 'uts']

const READS = Right.FD_READ | Right.FD_SEEK

const living = (process: Process): KernelProcess => process as KernelProcess

/** What the link of `/proc/<pid>/fd/N` reads, as Linux names each kind. */
export function descriptorName (open: OpenFile): string {
  const number = anonymousInode(open)
  if (open instanceof DirectoryFile) return open.path ?? '/ (deleted)'
  const at = openedPath(open)
  if (at !== undefined) return at
  switch (open.kind) {
    case 'pipe': return `pipe:[${number}]`
    case 'socket':
    case 'stream': return `socket:[${number}]`
    case 'event': return open instanceof TimerFile ? 'anon_inode:[timerfd]'
      : open instanceof SignalFile ? 'anon_inode:[signalfd]'
        : open instanceof Inotify ? 'anon_inode:inotify' : 'anon_inode:[eventfd]'
    case 'epoll': return 'anon_inode:[eventpoll]'
    case 'terminal': return (open as { readonly path?: string }).path ?? '/dev/pts/0'
    default: return `anon_inode:[${open.kind}]`
  }
}

/** The link of a descriptor may be read and written as far as the descriptor may. */
function accessMode (open: OpenFile): number {
  if ((open as { readonly pathOnly?: boolean }).pathOnly === true) return 0
  const [reads, writes] = [(open.rights.base & Right.FD_READ) !== 0n, (open.rights.base & Right.FD_WRITE) !== 0n]
  if (open.kind === 'directory') return 0o500
  // An epoll instance and its like are neither read nor written, and open for both.
  return (reads === writes ? 0o700 : 0) | (reads ? 0o500 : 0) | (writes ? 0o300 : 0)
}

function descriptors (target: KernelProcess, info: boolean): MadeDirectory {
  return {
    kind: 'dir',
    list: () => [...target.fds.entries()].map(([fd]) => String(fd)),
    child: (name) => {
      const open = /^\d{1,6}$/.test(name) ? target.fds.get(Number(name)) : undefined
      if (open === undefined) return undefined
      if (!info) return link(() => descriptorName(open.file), { file: () => open.file, about: () => ({ size: 64n, mode: accessMode(open.file) }) })
      return file(() => {
        const position = open.file instanceof Positioned ? open.file.tell() : 0
        return lines([`pos:\t${position}`, `flags:\t0${fdinfoFlags(open.file, open.closeOnExec).toString(8)}`, 'mnt_id:\t1', `ino:\t${anonymousInode(open.file)}`, ...watchLines(open.file)])
      })
    }
  }
}

/** Linux's open flags: the access, O_APPEND, O_NONBLOCK, O_CLOEXEC. */
/** A line for each watch of an inotify instance, newest first, with the flags of its mask that Linux shows. */
function watchLines (file: OpenFile): string[] {
  if (!(file instanceof Inotify)) return []
  return [...file.watches.values()].reverse().map((watch) =>
    `inotify wd:${watch.wd.toString(16)} ino:${inodeFor(watch.path()).toString(16)} sdev:${FILES_DEVICE.toString(16)} mask:${((watch.mask & (EVENTS | IN.EXCL_UNLINK | IN.ONESHOT)) >>> 0).toString(16)} ignored_mask:0`)
}

function fdinfoFlags (open: OpenFile, closeOnExec: boolean): number {
  const write = (open.rights.base & 64n) !== 0n
  const read = (open.rights.base & 2n) !== 0n
  const access = write && read ? 2 : write ? 1 : 0
  return access | ((open.flags & 1) !== 0 ? 0o2000 : 0) | ((open.flags & 4) !== 0 ? 0o4000 : 0) | (closeOnExec ? 0o2000000 : 0)
}

/**
 * The arguments or the environment as they stand in the program's memory: a program that writes over one, to hide it or to name itself, has
 * changed what others read. One that has yet to ask for them has what it was started with.
 */
function startText (of: KernelProcess, which: 'args' | 'env'): Uint8Array {
  const block = of.startText[which]
  if (block === undefined) return argumentBytes(of[which].map((each) => `${each}\0`).join(''))
  const bytes = of.memory.bytes(block.start, block.end - block.start).slice()
  // A name written over the end of the arguments: Linux gives it alone.
  return which === 'args' && bytes.length > 0 && bytes.at(-1) !== 0 && bytes.includes(0) ? bytes.subarray(0, bytes.indexOf(0) + 1) : bytes
}

/** `struct { unsigned long key, value; }` as a 32-bit program reads it, ended by AT_NULL. */
function auxv (who: KernelProcess): Uint8Array {
  const { credentials } = who
  const pairs = [[6, 65536], [17, 100], [11, credentials.uid], [12, credentials.euid], [13, credentials.gid], [14, credentials.egid], [23, 0], [16, 0], [0, 0]]
  return new Uint8Array(new Uint32Array(pairs.flat()).buffer)
}

/** The names Linux answers in `/proc/<pid>` and in `task/<tid>`. */
function entries (kernel: Kernel, target: KernelProcess, thread: KernelThread | undefined): Record<string, MadeNode | (() => MadeNode)> {
  const facts = () => factsOf(kernel, target, thread)
  const dead = target.status !== undefined
  return {
    cmdline: file(() => dead ? '' : startText(target, 'args')),
    environ: file(() => dead ? '' : startText(target, 'env')),
    comm: file(() => `${facts().comm}\n`, (_asker, data) => {
      const name = new TextDecoder().decode(data).slice(0, 15)
      if (thread !== undefined) thread.name = name
      if (thread === undefined || thread.tid === target.pid) target.attributes.name = name
    }),
    stat: file(() => statLine(facts())),
    statm: file(() => statmLine(facts())),
    status: file((asker) => statusText(target, facts(), machineOf(asker.kernel).processors)),
    maps: file(() => dead ? '' : mapsText(programPath(target.program), bytesHeld(target), mappingsFor(kernel).of(target))),
    smaps: file(() => dead ? '' : smapsText(mapsText(programPath(target.program), bytesHeld(target), mappingsFor(kernel).of(target)))),
    smaps_rollup: file(() => {
      const kb = Math.floor(facts().size / 1024)
      const row = (name: string, value: number): string => `${`${name}:`.padEnd(16)}${String(value).padStart(8)} kB`
      return lines([`00000000-${facts().size.toString(16).padStart(8, '0')} ---p 00000000 00:00 0                          [rollup]`,
        row('Rss', kb), row('Pss', kb), row('Shared_Clean', 0), row('Shared_Dirty', 0), row('Private_Clean', 0), row('Private_Dirty', kb), row('Referenced', kb), row('Anonymous', kb), row('Swap', 0), row('SwapPss', 0), row('Locked', 0)])
    }),
    limits: file(() => limitsText(target.attributes.limits)),
    mounts: file(() => mountsText()),
    mountinfo: file(() => mountinfoText()),
    mountstats: file(() => mountstatsText()),
    cgroup: text('0::/\n'),
    oom_score: text('0\n'),
    oom_score_adj: file(() => `${scores.get(target) ?? 0}\n`, (_asker, data) => { scores.set(target, adjustment(data)) }),
    loginuid: file(() => `${target.credentials.uid}\n`),
    sessionid: text('1\n'),
    uid_map: text('         0          0 4294967295\n'),
    gid_map: text('         0          0 4294967295\n'),
    setgroups: text('allow\n'),
    personality: file(() => `${target.attributes.persona.toString(16).padStart(8, '0')}\n`),
    wchan: file(() => facts().state === 'S' ? 'do_wait' : '0'),
    // Without what a thread read of a shipped file by itself (shared-reads.ts).
    io: file(() => lines([`rchar: ${target.io.readBytes}`, `wchar: ${target.io.writtenBytes}`, `syscr: ${target.io.reads}`, `syscw: ${target.io.writes}`, 'read_bytes: 0', 'write_bytes: 0', 'cancelled_write_bytes: 0'])),
    schedstat: file(() => `${facts().userTime * 10_000_000} 0 1\n`),
    auxv: file(() => auxv(target)),
    exe: () => link(() => dead ? '' : programPath(target.program), {
      file: () => dead ? undefined : openProgram(vfsFor(kernel), target.program, 0, READS),
      reopen: (flags, rights) => {
        if ((rights & Right.FD_WRITE) !== 0n) fail('ETXTBSY')
        return dead ? undefined : openProgram(vfsFor(kernel), target.program, flags, rights)
      }
    }),
    cwd: () => link(() => target.cwd),
    root: () => link('/'),
    fd: () => descriptors(target, false),
    fdinfo: () => descriptors(target, true),
    ns: () => folder(Object.fromEntries(NAMESPACES.map((name) => [name, link(`${name.replace('_for_children', '')}:[${4026531835 + NAMESPACES.indexOf(name)}]`)]))),
    net: () => netFolder()
  }
}

const scores = new WeakMap<KernelProcess, number>()
function adjustment (data: Uint8Array): number {
  const value = Number(new TextDecoder().decode(data).trim())
  return Number.isInteger(value) && value >= -1000 && value <= 1000 ? value : 0
}

function tasks (kernel: Kernel, target: KernelProcess, path: string): MadeDirectory {
  return {
    kind: 'dir',
    list: () => [...target.threads.keys()].map(String),
    child: (name) => {
      const thread = /^\d{1,7}$/.test(name) ? target.threads.get(Number(name)) as KernelThread | undefined : undefined
      return thread === undefined ? undefined : folder(entries(kernel, target, thread), `${path}/${name}`)
    }
  }
}

export function processFolder (kernel: Kernel, process: Process): MadeDirectory {
  const target = living(process)
  const path = `/proc/${target.pid}`
  return folder({ ...entries(kernel, target, undefined), task: () => tasks(kernel, target, `${path}/task`) }, path)
}

/** `/proc/thread-self`: the calling thread's folder. */
export function threadFolder (asker: Asker, thread: KernelThread): MadeDirectory {
  const target = living(asker.process)
  return folder(entries(asker.kernel, target, thread), `/proc/${target.pid}/task/${thread.tid}`)
}
