// A small program that grows its memory and looks for what another thread says of it, and what a test asks of it.

import { stepsAhead } from '../../memory-size.js'
import { readModuleInfo } from '../../module-info.js'
import { joined, leb } from '../../wasm-code.js'

export const PAGES = 3
export const MOST = 4000
/** Enough that the thread is among them, and at none of the places where an engine catches up, when the memory grows. */
const LOOKS = 20_000
export const TOLD = 1024

/**
 * `use()` looks for an address at TOLD, LOOKS times and without a loop, then stores 7 there and loads it: what it answers, or -1
 * when it was told none. `grow` and `size` are the program's own `memory.grow` and `memory.size`.
 */
export function program (most = MOST, looks = LOOKS): Uint8Array {
  const text = (name: string): number[] => [name.length, ...new TextEncoder().encode(name)]
  const section = (id: number, body: readonly number[]): number[] => [id, ...leb(body.length), ...body]
  const body = (code: readonly number[]): number[] => [...leb(code.length), ...code]
  const look = [0x41, ...leb(TOLD), 0xfe, 0x10, 2, 0, 0x22, 0, 0x0d, 0]
  const use = [1, 1, 0x7f, 0x02, 0x40, ...Array.from({ length: looks }, () => look).flat(), 0x41, 0x7f, 0x0f, 0x0b, 0x20, 0, 0x41, 7, 0x36, 2, 0, 0x20, 0, 0x28, 2, 0, 0x0b]
  return joined([
    [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    section(1, [2, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f]),
    section(2, [1, ...text('env'), ...text('memory'), 2, 3, ...leb(PAGES), ...leb(most)]),
    section(3, [3, 0, 1, 0]),
    section(7, [3, ...text('use'), 0, 0, ...text('grow'), 0, 1, ...text('size'), 0, 2]),
    section(10, [3, ...body(use), ...body([0, 0x20, 0, 0x40, 0, 0x0b]), ...body([0, 0x3f, 0, 0x0b])])
  ])
}

/** `program(most, 1)` with other code for its `grow`. */
export function withGrow (most: number, code: readonly number[]): Uint8Array {
  const text = Buffer.from(program(most, 1))
  const old = Buffer.from([6, 0, 0x20, 0, 0x40, 0, 0x0b])
  const at = text.indexOf(old)
  const made = Buffer.concat([text.subarray(0, at), Buffer.from([code.length, ...code]), text.subarray(at + old.length)])
  // So small a program has the size of each section in one byte.
  for (let from = 8; from < made.length; from += 2 + (made[from + 1] as number)) {
    if (made[from] === 10) { made[from + 1] = (made[from + 1] as number) + code.length + 1 - old.length; break }
  }
  if (!WebAssembly.validate(made)) throw new Error('it is no module')
  return new Uint8Array(made)
}

export interface Exports { readonly use: () => number, readonly grow: (pages: number) => number, readonly size: () => number }

/** The program in a memory as the host makes it. */
export function made (bytes: Uint8Array, maximum = MOST): { memory: WebAssembly.Memory, module: WebAssembly.Module, exports: Exports, sizePage: number | undefined } {
  const info = readModuleInfo(bytes)
  const { imports, sizePage } = info
  const imported = imports.find((entry) => entry.kind === 'memory')
  if (imported?.kind !== 'memory') throw new Error('it imports no memory')
  const memory = new WebAssembly.Memory({ initial: imported.limits.minimum, maximum, shared: true })
  stepsAhead(memory, info)
  const module = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>)
  return { memory, module, sizePage, exports: new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as Exports }
}

/** `program(MOST, 1)` as hosts before this one rewrote it: three ways to grow a memory, the last with a bound. */
export const OLD = {
  'one without a bound': 'AGFzbQEAAAABGAVgAAF/YAF/AX9gAX8Bf2ABfwF/YAABfwIRAQNlbnYGbWVtb3J5AgMEoB8DBwYAAQACAwQHFQMDdXNlAAAEZ3JvdwABBHNpemUAAgqyAQYfAQF/AkBBgAgQAyIADQBBfw8LIABBBzYCACAAKAIACwYAIAAQBAsEABAFCy0AIABBA2pBEHY/AE8EQEEAQAAaCyAA/hACAEGAgAwoAgA/AEsEQEEAQAAaCwtFAQN/IABAACEBAkAgAEUNACABQX9GDQAgASAAaiECA0BBgIAM/hACACIDIAJPDQFBgIAMIAMgAv5IAgAgA0cNAAsLIAELEAEBf0EDPwAiACAAQQRGGwsADQtvcml2b24uc2l6ZQM=',
  'one that leaves a growth by nothing': 'AGFzbQEAAAABGAVgAAF/YAF/AX9gAX8Bf2ABfwF/YAABfwIRAQNlbnYGbWVtb3J5AgMEoB8DBwYAAQACAwQHFQMDdXNlAAAEZ3JvdwABBHNpemUAAgq5AQafgICAAAEBfwJAQYAIEAMiAA0AQX8PCyAAQQc2AgAgACgCAAuGgICAAAAgABAEC4SAgIAAABAFCy0AIABBA2pBEHY/AE8EQEEAQAAaCyAA/hACAEGAgAwoAgA/AEsEQEEAQAAaCwtAAQN/IABAACEBAkAgAUF/Rg0AIAEgAGohAgNAQYCADP4QAgAiAyACTw0BQYCADCADIAL+SAIAIANHDQALCyABCxABAX9BAz8AIgAgAEEERhsLAA0Lb3Jpdm9uLnNpemUD',
  'one with a bound': 'AGFzbQEAAAABGAVgAAF/YAF/AX9gAX8Bf2ABfwF/YAABfwIRAQNlbnYGbWVtb3J5AgMEoB8DBwYAAQACAwQHFQMDdXNlAAAEZ3JvdwABBHNpemUAAgraAQafgICAAAEBfwJAQYAIEAMiAA0AQX8PCyAAQQc2AgAgACgCAAuGgICAAAAgABAEC4SAgIAAABAFCy0AIABBA2pBEHY/AE8EQEEAQAAaCyAA/hACAEGAgAwoAgA/AEsEQEEAQAAaCwthAQN/AkAgAEUNAEGEgAwoAgAiA0UNAD8AIABqIANNDQBBfw8LIABAACEBAkAgAUF/Rg0AIAEgAGohAgNAQYCADP4QAgAiAyACTw0BQYCADCADIAL+SAIAIANHDQALCyABCxABAX9BAz8AIgAgAEEERhsLAA0Lb3Jpdm9uLnNpemUD'
}

export const rewrittenBefore = (how: keyof typeof OLD): Uint8Array => new Uint8Array(Buffer.from(OLD[how], 'base64'))
