// The text of a stall report: each process and thread, the call it is in and since when, what it waits on and how that
// stands now, its signals. A waiter whose condition holds already is marked `COULD GO ON`: that is a lost wake.

import { ARENA } from '../../arena/layout.js'
import { signalName } from '../../signal-names.js'
import type { Sleep } from '../call.js'
import { jobOf } from '../jobs/groups.js'
import type { KernelThread } from '../process.js'
import { processSignals, queuedSet, threadSignals, type SignalInfo } from '../signal-state.js'
import type { Kernel, OpenFile, Process, Waitable } from '../types.js'

const MARK = 'COULD GO ON'
const ago = (at: number): string => `${((performance.now() - at) / 1000).toFixed(1)} s`
const hex = (value: number): string => `0x${value.toString(16)}`
const named = (signals: Iterable<number>): string => [...signals].map((signal) => signalName(signal)).join(' ')
const inMask = (mask: bigint): number[] => Array.from({ length: 64 }, (_, index) => index + 1).filter((signal) => (mask >> BigInt(signal - 1) & 1n) !== 0n)
const queue = (list: readonly SignalInfo[]): string => named(list.map((one) => one.signal))

function isFile (source: Waitable): source is OpenFile {
  return typeof (source as Partial<OpenFile>).readiness === 'function'
}

function fdsOf (process: Process, file: OpenFile): string {
  const fds = [...process.fds.entries()].flatMap(([fd, descriptor]) => descriptor.file === file ? [fd] : [])
  return fds.length === 0 ? 'no descriptor' : `fd ${fds.join(',')}`
}

function describeFile (process: Process, file: OpenFile): string {
  const now = file.readiness()
  const flags = [now.readable ? 'readable' : '', now.writable ? 'writable' : '', now.hangup ? 'hangup' : '', now.error !== 0 ? `error ${now.error}` : ''].filter(Boolean)
  return `${file.constructor.name} ${fdsOf(process, file)}: ${flags.join(' ') || 'nothing'}, ${now.available} bytes`
}

function sleepLines (process: Process, sleep: Sleep): string[] {
  const { until: end, describe } = sleep.options
  const until = typeof end === 'function' ? end() : end
  const limit = until === undefined || !Number.isFinite(until)
    ? 'no time limit'
    : until < performance.now() - 1000 ? `${MARK}: its time ran out ${ago(until)} ago` : `time limit in ${((until - performance.now()) / 1000).toFixed(1)} s`
  const sources = describe?.() ?? sleep.sources.map((source) => isFile(source) ? describeFile(process, source) : source.constructor.name)
  return [`    waiting ${ago(sleep.since)}, ${limit}`, ...sources.map((line) => `      on ${line}`)]
}

/** The futex a thread sleeps on in its own Worker, which no call of the kernel shows. */
function futexLine (thread: KernelThread): string | undefined {
  const address = thread.channel.futex
  if (address === undefined) return undefined
  const { expected, limit, since } = thread.channel.futexWait
  const shared = address >= ARENA
  const memory = shared ? thread.process.memory.upper : thread.process.rawMemory
  const offset = shared ? address - ARENA : address
  const buffer = memory?.buffer
  const value = buffer !== undefined && offset + 4 <= buffer.byteLength ? Atomics.load(new Int32Array(buffer, offset, 1), 0) : undefined
  const moved = value !== undefined && value !== expected ? `  ${MARK}: the word has changed` : ''
  return `    futex ${hex(address)} (${shared ? 'shared' : 'private'}) waits while ${expected}, now ${value ?? 'outside'}, ` +
    `${limit < 0 ? 'no time limit' : `limit ${limit} ms`}, ${Math.floor(Date.now() / 1000) - since} s${moved}`
}

function signalLines (thread: KernelThread): string[] {
  const { blocked, queue: waiting, delivering, awaited } = threadSignals(thread)
  const untaken = thread.channel.untakenSignals()
  const due = untaken.filter((signal) => (blocked >> BigInt(signal - 1) & 1n) === 0n)
  const lines = [
    blocked !== 0n ? `blocks ${named(inMask(blocked))}` : '',
    awaited !== 0n ? `sigtimedwait for ${named(inMask(awaited))}` : '',
    waiting.length > 0 ? `queued ${queue(waiting)}` : '',
    delivering.length > 0 ? `delivering ${queue(delivering)}` : '',
    untaken.length > 0 ? `marked and not taken ${named(untaken)}${due.length > 0 && thread.waiting ? `  ${MARK}` : ''}` : ''
  ].filter(Boolean)
  return lines.map((line) => `    signals: ${line}`)
}

function threadLines (kernel: Kernel, thread: KernelThread): string[] {
  const { asked } = thread
  const lines: string[] = []
  const pending = thread.channel.read()
  if (asked !== undefined && !asked.answered) {
    lines.push(`  thread ${thread.tid} in ${asked.call.name}(${asked.call.args.map(String).join(', ')}) for ${ago(asked.at)}`)
  } else if (pending !== undefined) {
    lines.push(`  thread ${thread.tid} wrote ${pending.name}, not served yet: lost if a later report says the same`)
  } else {
    lines.push(`  thread ${thread.tid} in no call${asked === undefined ? '' : `, the last ${asked.call.name} ${ago(asked.at)} ago`}`)
  }
  const futex = futexLine(thread)
  if (futex !== undefined) lines.push(futex)
  for (const sleep of thread.sleeps ?? []) lines.push(...sleepLines(thread.borrowed ?? thread.process, sleep))
  if (thread.borrowed !== undefined) lines.push(`    lent to the vfork child ${thread.borrowed.pid}`)
  if (asked?.call.name === 'proc_join' && !asked.answered) {
    const ended = [...kernel.processes.values()].filter((other) => other.parent === thread.process && other.status !== undefined)
    if (ended.length > 0) lines.push(`    ${MARK}: child ${ended.map((child) => child.pid).join(', ')} has ended`)
  }
  return [...lines, ...signalLines(thread)]
}

function processLines (kernel: Kernel, process: Process): string[] {
  const job = jobOf(process)
  const shared = processSignals(process)
  const lines = [`process ${process.pid} of ${process.parent?.pid ?? 0}: ${process.args.join(' ').slice(0, 120)}` +
    (process.status === undefined ? '' : ` (ended ${JSON.stringify(process.status)})`) + (job.stopped !== 0 ? ' (stopped)' : '')]
  if (shared.queue.length > 0) lines.push(`  queued for the process: ${queue(shared.queue)}`)
  if (job.waiting.length > 0) lines.push(`  waiting for SIGCONT: ${queue(job.waiting)}`)
  if (shared.early !== undefined) lines.push(`  held until the fork's child is ready: ${queue(shared.early.held)}`)
  const unblocked = queuedSet(shared.queue) & ~[...process.threads.values()].reduce((mask, thread) => mask & threadSignals(thread).blocked, ~0n)
  if (unblocked !== 0n) lines.push(`  ${MARK}: a thread takes ${named(inMask(unblocked))}, which is queued`)
  for (const thread of process.threads.values()) lines.push(...threadLines(kernel, thread as KernelThread))
  return lines
}

export function stallReport (kernel: Kernel): string {
  return [...kernel.processes.values()].flatMap((process) => processLines(kernel, process)).join('\n') + '\n'
}
