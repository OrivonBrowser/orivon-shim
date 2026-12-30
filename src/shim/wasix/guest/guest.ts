// One thread of a program as its Worker sees it: what every part of the guest uses to ask the kernel and to leave.

import { GuestMemory } from '../../wasi/memory.js'
import type { AnyCallName } from '../abi.js'
import { ARENA } from '../arena/layout.js'
import { Flag, GuestChannel } from '../channel.js'
import { CpuTimes } from '../cpu-time.js'
import type { Run } from '../messages.js'
import { deliverSignals } from './reentry.js'
import { trapFunction } from './trap.js'
import type { Guest } from './types.js'

export function createGuest (run: Run, ring: () => void, wasm: typeof WebAssembly): Guest {
  const channel = new GuestChannel(run.channel, ring)
  const memory = new GuestMemory()
  memory.bind(run.memory)
  if (run.arena !== undefined) memory.bindUpper(run.arena, ARENA)
  const trap = trapFunction(wasm)
  let left = false
  let failure: unknown
  let quiet = false
  let instance: WebAssembly.Instance
  const cpu = new CpuTimes(run.cpuTimes)
  cpu.begin(run.cpuSlot)
  channel.blocked = (blocked) => { if (blocked) cpu.blocks(run.cpuSlot); else cpu.wakes(run.cpuSlot) }

  const guest: Guest = {
    run,
    channel,
    cpu,
    memory,
    wasm,
    get instance () { return instance },
    set instance (value) { instance = value },
    get left () { return left },
    get failure () { return failure },
    abort (error) {
      failure = error
      return trap()
    },
    call (name: AnyCallName, ...args) {
      const result = channel.call(name, args)
      guest.attend()
      return result
    },
    attend (deliver = deliverSignals) {
      const flags = channel.flags
      if (flags === 0) return
      if ((flags & Flag.END) !== 0) guest.end()
      if ((flags & Flag.LINK) !== 0) guest.onLibraries()
      // Until the program is instantiated, which linking its libraries takes calls to do, there is no handler to run:
      // a signal stays pending for the first call after.
      if ((flags & Flag.SIGNAL) !== 0 && instance !== undefined && !quiet) deliver(guest, channel.takeSignals())
    },
    level () {
      if ((channel.flags & Flag.LINK) === 0) return
      const before = quiet
      quiet = true
      try { guest.onLibraries() } finally { quiet = before }
    },
    end () {
      left = true
      return trap()
    },
    onSignals: () => {},
    onLibraries: () => {},
    onUnwound: undefined,
    onRewind: undefined,
    constructing: 0
  }
  return guest
}
