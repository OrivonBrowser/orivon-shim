import { describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { argumentBytes, Budget, stringArray } from '../kernel/programs/arguments.js'

describe('the arguments of a program', () => {
  it('keeps every byte, part of UTF-8 or not', () => {
    const memory = new WebAssembly.Memory({ initial: 1 })
    const bytes = Uint8Array.of(0x61, 0xff, 0xce, 0xb1, 0x81, 0xce, 0, 0xf0, 0x9f, 0x98, 0x80, 0)
    new Uint8Array(memory.buffer).set(bytes, 16)
    new DataView(memory.buffer).setUint32(0, 16, true)
    new DataView(memory.buffer).setUint32(4, 23, true)
    const guest = new GuestMemory()
    guest.bind(memory)
    const read = stringArray(guest, 0, 2, new Budget())
    expect(read.map((each) => [...argumentBytes(each)])).toEqual([[...bytes.subarray(0, 6)], [...bytes.subarray(7, 11)]])
    expect(read[1]).toBe('\u{1f600}')
  })

  it('refuses one string of an array longer than Linux takes, however much room is left', () => {
    const memory = new WebAssembly.Memory({ initial: 3 })
    const guest = new GuestMemory()
    guest.bind(memory)
    new DataView(memory.buffer).setUint32(0, 16, true)
    new Uint8Array(memory.buffer).fill(0x61, 16, 16 + (1 << 17))
    expect(() => stringArray(guest, 0, 1, new Budget())).toThrow()
    new Uint8Array(memory.buffer)[16 + (1 << 17) - 1] = 0
    expect(stringArray(guest, 0, 1, new Budget())[0]).toHaveLength((1 << 17) - 1)
  })
})
