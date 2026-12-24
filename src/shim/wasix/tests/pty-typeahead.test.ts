// Bytes typed while a terminal is out of line mode are still in the order they were typed once it is in line mode
// again: a shell that reads with readline switches both ways around every line, with more already typed behind it.

import { describe, expect, it } from 'vitest'
import { LineDiscipline } from '../kernel/pty/discipline.js'
import { copyTermios, LFLAG } from '../kernel/pty/termios.js'

const bytes = (text: string): number[] => [...new TextEncoder().encode(text)]
const wire = { echo: () => {}, signal: () => {}, send: () => {} }

describe('what was typed ahead', () => {
  it('keeps its order when the terminal goes back to lines', () => {
    const discipline = new LineDiscipline(wire)
    const lines = discipline.modes
    const raw = copyTermios(lines)
    raw.lflag &= ~LFLAG.ICANON
    discipline.setModes(raw)
    for (const byte of bytes('here\rEND\r')) discipline.receive(byte)
    discipline.setModes(lines)
    const typed = new TextDecoder()
    let got = ''
    while (discipline.waiting) got += typed.decode(discipline.take(1024))
    expect(got).toBe('here\nEND\n')
  })
})
