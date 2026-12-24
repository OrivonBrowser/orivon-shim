// Every call the kernel answers, by name. A name two parts answer is a mistake, and throws where the kernel is built.

import type { CallFamily, CallFunction } from '../types.js'
import { programCalls } from './program.js'
import { ioCalls } from './io.js'
import { filesCalls } from './files.js'
import { pipesCalls } from './pipes.js'
import { waitingCalls } from './waiting.js'
import { socketsCalls } from './sockets.js'
import { threadsCalls } from './threads.js'
import { processesCalls } from './processes.js'
import { forkCalls } from './fork.js'
import { signalsCalls } from './signals.js'
import { terminalCalls } from './terminal.js'
import { librariesCalls } from './libraries.js'
import { systemCalls } from './system.js'
import { linuxCalls } from './linux.js'

const FAMILIES: readonly CallFamily[] = [
  programCalls, ioCalls, filesCalls, pipesCalls, waitingCalls, socketsCalls, threadsCalls, processesCalls, forkCalls,
  signalsCalls, terminalCalls, librariesCalls, systemCalls, linuxCalls
]

export function callTable (families: readonly CallFamily[] = FAMILIES): ReadonlyMap<string, CallFunction> {
  const table = new Map<string, CallFunction>()
  for (const [name, answer] of families.flatMap((family) => Object.entries(family))) {
    if (table.has(name)) throw new Error(`two parts of the kernel answer ${name}`)
    table.set(name, answer)
  }
  return table
}
