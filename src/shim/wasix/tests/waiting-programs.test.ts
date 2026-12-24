// Pipes, socket pairs, event counters, poll and epoll with real programs (fixtures/waiting.c). The lines are Linux's,
// with WASI's errno numbers; they are Wasmer's wherever Wasmer does what Linux does: its pipe holds any amount, its epoll is edge-triggered
// only and misses hang-ups, its event counter accepts short reads, and it never ends some absolute sleeps.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('waiting')

const CASES: ReadonlyArray<readonly [name: string, does: string, lines: readonly string[]]> = [
  ['pipe', 'carries bytes, ends its reader, and fails a writer nobody reads with SIGPIPE and EPIPE', [
    'pipe 0 0',
    'type 4096 0',
    'flags 0 0',
    'write 5 0',
    'read-short 3 0',
    'read-rest 2 0',
    'read-write-end -1 8',
    'write-read-end -1 8',
    'zero-write 0 0',
    'read-empty -1 6',
    'write-last 3 0',
    'read-after-close 3 0',
    'read-end 0 0',
    'write-no-reader -1 64',
    'sigpipe 1',
    'write-ignored -1 64'
  ]],
  ['pipe-full', 'holds 64 KiB and takes a small write whole or not at all', [
    'held 64000 6',
    'atomic-full -1 6',
    'fill-rest 1536 0',
    'large-full -1 6',
    'full-pollout 0 0 in=0 out=0 hup=0 err=0 nval=0',
    'room-pollout 1 0 in=0 out=1 hup=0 err=0 nval=0',
    'large-partial 10000 0'
  ]],
  ['pipe-threads', 'finishes a large write as another thread reads', [
    'blocking-large 150000 0',
    'drained 150000'
  ]],
  ['event', 'counts as Linux does, one at a time as a semaphore', [
    'read-initial 8 0',
    'value 3',
    'read-zero -1 6',
    'write 8 0',
    'write2 8 0',
    'read-sum 8 0',
    'value 6',
    'read-short -1 28',
    'write-short -1 28',
    'write-max -1 28',
    'write-nearly 8 0',
    'write-over -1 6',
    'full 1 0 in=1 out=0 hup=0 err=0 nval=0',
    'sem 8 0',
    'value 1',
    'sem 8 0',
    'value 1',
    'sem -1 6',
    'value 0',
    'type 0',
    'empty 1 0 in=0 out=1 hup=0 err=0 nval=0'
  ]],
  ['event-block', 'wakes a blocked read of an event counter', [
    'blocking-read 8 0',
    'value 1'
  ]],
  ['poll', 'answers poll of pipes: ready, hung up, not open', [
    'empty-in 0 0 in=0 out=0 hup=0 err=0 nval=0',
    'out 1 0 in=0 out=1 hup=0 err=0 nval=0',
    'in-on-write-end 0 0 in=0 out=0 hup=0 err=0 nval=0',
    'data-in 1 0 in=1 out=0 hup=0 err=0 nval=0',
    'closed-with-data 1 0 in=1 out=0 hup=1 err=0 nval=0',
    'closed-empty 1 0 in=0 out=0 hup=1 err=0 nval=0',
    'nval 1 0 in=0 out=0 hup=0 err=0 nval=1',
    'no-reader 1 0 in=0 out=1 hup=0 err=1 nval=0',
    'negative 0 0 in=0 out=0 hup=0 err=0 nval=0',
    'file 1 0 in=1 out=1 hup=0 err=0 nval=0',
    'poll-nothing 0 0'
  ]],
  ['clocks', 'sleeps for poll, usleep, nanosleep and both absolute clocks', [
    'poll-timeout 0 0',
    'waited 1',
    'usleep 0 0',
    'waited 1',
    'nanosleep 0 0',
    'waited 1',
    'abstime 0 0',
    'waited 1',
    'abstime 0 0',
    'waited 1'
  ]],
  ['raw', 'answers poll_oneoff with only the clocks that fired, a bad descriptor as an event, and none as EINVAL', [
    'zero 28 0',
    'two-clocks 0 1 [2 e0 t0 n0 f0]',
    'ready-and-clock 0 1 [7 e0 t1 n3 f0]',
    'writer-gone 0 1 [7 e0 t1 n3 f1]',
    'bad-fd 0 1 [7 e8 t1 n0 f0]',
    'one-ns 0 1 [9 e0 t0 n0 f0]'
  ]],
  ['epoll', 'is level and edge triggered and one-shot, and reports hang-ups and errors unasked', [
    'add 0 0',
    'add-again -1 20',
    'mod-absent -1 44',
    'del-absent -1 44',
    'add-bad-fd -1 8',
    'empty 0 0',
    'level 1 0 [1 in]',
    'level-again 1 0 [1 in]',
    'mod-edge 0 0',
    'edge 1 0 [1 in]',
    'edge-again 0 0',
    'edge-new-data 1 0 [1 in]',
    'mod-oneshot 0 0',
    'oneshot 1 0 [1 in]',
    'oneshot-spent 0 0',
    'rearmed 1 0 [1 in]',
    'drained 0 0',
    'writer-gone 1 0 [1 hup]',
    'del 0 0',
    'after-del 0 0',
    'writable 1 0 [2 out]',
    'no-reader 1 0 [2 out err]',
    'closed-watched 0 0'
  ]],
  ['epoll-posix', 'keeps a file open under another descriptor, nests, and refuses a loop', [
    'dup-kept 1 0 [1 in]',
    'outer-add 0 0',
    'nested 1 0 [3 in]',
    'loop -1 32',
    'self -1 28',
    'last-closed 0 0',
    'add-file -1 63'
  ]],
  ['epoll-fair', 'takes turns when more files are ready than there is room for', [
    'round 2',
    'round 2',
    'seen 15'
  ]],
  ['epoll-threads', 'wakes a wait when another thread adds a ready file', [
    'woken-by-add 1 0',
    'timeout 0 0',
    'waited 1',
    'maxevents -1 28'
  ]],
  ['pair', 'joins two stream sockets both ways', [
    'pair 0 0',
    'type 49152',
    'write 4 0',
    'read 4 0',
    'back 2 0',
    'read-joined 4 0',
    'read-after-close 4 0',
    'read-eof 0 0',
    'peer-closed 1 0 in=1 out=0 hup=1 err=0 nval=0',
    'write-after-close -1 64',
    'fresh 1 0 [1 out]',
    'closed 1 0 [1 in out hup rdhup]'
  ]],
  ['pair-dgram', 'keeps the bounds of datagrams', [
    'pair 0 0',
    'type 49152',
    'first 3 0',
    'cut 3 0',
    'rest-gone -1 6'
  ]],
  ['echo', 'echoes eight peers at once through an edge-triggered epoll', [
    'echoed 320000 same=1 server=1'
  ]]
]

describe('waiting on the WASIX host', () => {
  it.each(CASES)('%s %s', async (name, _does, lines) => {
    const result = await runProgram(program, { guestSource, args: ['waiting.wasm', name] })
    expect(result.stdout.split('\n').slice(0, -1)).toEqual(lines)
    expect(result.code).toBe(0)
  })

  it('waits for the input of the site in poll', async () => {
    const stdin = new InputQueue()
    let written = ''
    // Typed once the program has said that nothing was there yet, however long it took to start.
    const stdout = (data: Uint8Array): void => {
      const before = written
      written += new TextDecoder().decode(data)
      const says = (line: string): boolean => !before.includes(line) && written.includes(line)
      if (says('nothing-yet')) setTimeout(() => { stdin.push(new TextEncoder().encode('typed')) }, 100)
      if (says('read 5')) setTimeout(() => { stdin.end() }, 100)
    }
    await runProgram(program, { guestSource, args: ['waiting.wasm', 'input'], stdin, stdout })
    expect(written.split('\n').slice(0, -1)).toEqual([
      'nothing-yet 0 0 in=0 out=0 hup=0 err=0 nval=0', 'waited 1 0', 'read 5 0', 'waited-end 1 0', 'end 0 0'
    ])
  })
})
