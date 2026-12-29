import { describe, expect, it } from 'vitest'
import { Compiler } from '../kernel/programs/compile.js'

const told = async (...bytes: number[]): Promise<string> => await new Compiler(WebAssembly).compile(Uint8Array.from(bytes)).then(() => 'compiled', (error: Error) => error.message)

describe('bytes that are no WebAssembly module', () => {
  it('a native program is named as one, whatever its sections would read as', async () => {
    for (const magic of [[0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0xff], [0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0]]) {
      expect(await told(...magic)).toBe('this is a program for a computer\'s own processor, not a WebAssembly module: build the program from its source with orivon-cc')
    }
  })

  it('a text file says it is no module', async () => {
    expect(await told(...new TextEncoder().encode('int main(void) {}\n'))).toBe('these bytes are not a WebAssembly module: build the program from its source with orivon-cc')
  })
})
