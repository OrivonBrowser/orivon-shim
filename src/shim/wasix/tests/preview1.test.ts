// The calls that belong to the machine, run as a program on this host; the expected text is what
// `wasmer run --net` prints for the same module, except `port_addr_list`, which lists the addresses
// (addresses.test.ts) where Wasmer on an ordinary network answers NOTSUP.

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it } from 'vitest'
import { systemCalls } from '../kernel/calls/system.js'
import { E } from '../errno.js'
import { GuestMemory } from '../../wasi/memory.js'
import type { Call } from '../kernel/types.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) })

const program = fixture('preview1')
const run = async (name: string): Promise<RunResult> =>
  await runProgram(program, { guestSource, args: ['preview1.wasm', name] })

const PORT = `bridge 58
bridge_security 28
unbridge 58
dhcp 58
mac 58
mac_untouched 1
addr_add 58
addr_add_unspec 28
addr_add_tag 28
addr_remove 58
addr_remove_tag 28
addr_clear 58
addr_list 0
addr_list_untouched 0
gateway_set 58
route_add 58
route_add_time 58
route_remove 58
route_clear 58
route_list 58
mac_pointer 58
snapshot 0
`

const CLOCK = `settime 0
realtime 1000 1000 1000
set_monotonic 0
monotonic 5000
set_cpu 0
cpu 7
set_unknown 28
still_counting 1
`

describe('what belongs to the machine', () => {
  it('answers every port_* as the reference does on an ordinary network, and proc_snapshot', async () => {
    expect(await run('port')).toEqual({ code: 0, signal: null, stdout: PORT, stderr: '' })
  })

  it('sets a clock for this program alone, and reads it back', async () => {
    expect(await run('clock')).toEqual({ code: 0, signal: null, stdout: CLOCK, stderr: '' })
  })

  it('asks the network of the computer for nothing', () => {
    const memory = new GuestMemory()
    const buffer = new WebAssembly.Memory({ initial: 1 })
    memory.bind(buffer)
    const view = new Uint8Array(buffer.buffer)
    view[0] = 1
    view[512] = 1
    const forbidden = new Proxy({}, { get: () => { throw new Error('a port_ call reached the network or the site') } })
    const call = { memory, kernel: forbidden, process: forbidden } as unknown as Call
    const before = view.slice()
    for (const [name, answer] of Object.entries(systemCalls)) {
      // Reading the addresses is what it is for (addresses.test.ts).
      if (name === 'port_addr_list') continue
      const args = name === 'port_bridge' ? [0, 1, 2, 1, 1] : name.endsWith('_list') ? [256, 1024] : [0, 512]
      const errno = (answer as (call: Call, ...args: number[]) => number)(call, ...args)
      expect(errno, name).toBe(name === 'proc_snapshot' ? E.SUCCESS : E.NOTSUP)
    }
    expect(view).toEqual(before)
  })

  it('refuses a pointer past the end of memory rather than crashing', () => {
    const memory = new GuestMemory()
    memory.bind(new WebAssembly.Memory({ initial: 1 }))
    const call = { memory } as unknown as Call
    const addr = systemCalls.port_addr_add as (call: Call, ptr: number) => number
    expect(() => addr(call, 0x7ffffff0)).toThrow(RangeError)
  })
})
