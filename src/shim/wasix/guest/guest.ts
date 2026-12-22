// One thread of a program as its Worker sees it: what every part of the guest uses to ask the kernel and to leave.

import { GuestMemory } from '../../wasi/memory.js'
import type { AnyCallName } from '../abi.js'
import { Flag, GuestChannel } from '../channel.js'
import type { RunMessage } from '../messages.js'
import { deliverSignals } from './reentry.js'
import { trapFunction } from './trap.js'
import type { Guest } from './types.js'

export function createGuest (run: RunMessage, ring: () => void, wasm: typeof WebAssembly): Guest {
  const channel = new GuestChannel(run.channel, ring)
  const memory = new GuestMemory()
  memory.bind(run.memory)
  const trap = trapFunction(wasm)
  let left = false
  let instance: WebAssembly.Instance

  const guest: Guest = {
    run,
    channel,
    memory,
    wasm,
    get instance () { return instance },
    set instance (value) { instance = value },
    get left () { return left },
    call (name: AnyCallName, ...args) {
      const result = channel.call(name, args)
      guest.attend()
      return result
    },
    attend () {
      const flags = channel.flags
      if (flags === 0) return
      if ((flags & Flag.END) !== 0) guest.end()
      if ((flags & Flag.LINK) !== 0) guest.onLibraries()
      // Until the program is instantiated, which linking its libraries takes calls to do, there is no handler to run:
      // a signal stays pending for the first call after.
      if ((flags & Flag.SIGNAL) !== 0 && instance !== undefined) deliverSignals(guest, channel.takeSignals())
    },
    end () {
      left = true
      return trap()
    },
    onSignals: (signals) => {
      const handle = instance?.exports.__wasm_signal as ((signal: number) => void) | undefined
      for (const signal of signals) handle?.(signal)
    },
    onLibraries: () => {},
    onUnwound: undefined,
    onRewind: undefined
  }
  return guest
}
