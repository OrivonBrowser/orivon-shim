// Every function a guest answers without the kernel, or starts before it asks the kernel, by name.

import type { Guest, ImportFunction, LocalFamily } from '../types.js'
import { clocksFunctions } from './clocks.js'
import { identityFunctions } from './identity.js'
import { futexFunctions } from './futex.js'
import { stackFunctions } from './stack.js'
import { contextsFunctions } from './contexts.js'
import { closuresFunctions } from './closures.js'
import { codeFunctions } from './code.js'
import { librariesFunctions } from './libraries.js'
import { modulesFunctions } from './modules.js'
import { signalsFunctions } from './signals.js'
import { intlFunctions } from './intl.js'
import { preemptFunctions } from './preempt.js'
import { readsOver } from './reads.js'
import { shippedOver } from './shipped.js'

const FAMILIES: readonly LocalFamily[] = [
  clocksFunctions, identityFunctions, futexFunctions, stackFunctions, contextsFunctions, closuresFunctions,
  librariesFunctions, modulesFunctions, signalsFunctions, intlFunctions, preemptFunctions, codeFunctions
]

export function localFunctions (guest: Guest, families: readonly LocalFamily[] = FAMILIES): ReadonlyMap<string, ImportFunction | object> {
  const table = new Map<string, ImportFunction | object>()
  for (const [name, fn] of families.flatMap((family) => Object.entries(family(guest)))) {
    if (table.has(name)) throw new Error(`two parts of a guest answer ${name}`)
    if (fn !== undefined) table.set(name, fn)
  }
  readsOver(guest, table)
  shippedOver(guest, table)
  return table
}
