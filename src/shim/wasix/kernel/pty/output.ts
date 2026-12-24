// What a terminal does to what is written to it (`OPOST`), and the column it then stands in, which tab expansion and
// erasing a tab need.

import { IFLAG, OFLAG, type Termios } from './termios.js'

const NEWLINE = 10
const RETURN = 13
const TAB = 9
const BACKSPACE = 8
const SPACE = 32

export class Output {
  column = 0

  process (data: Uint8Array | readonly number[], modes: Termios): Uint8Array {
    const { oflag, iflag } = modes
    const post = (oflag & OFLAG.OPOST) !== 0
    const out: number[] = []
    for (const byte of data) {
      if (!post) { out.push(byte); continue }
      switch (byte) {
        case NEWLINE:
          if ((oflag & OFLAG.ONLRET) !== 0) this.column = 0
          if ((oflag & OFLAG.ONLCR) !== 0) { out.push(RETURN, NEWLINE); this.column = 0 } else out.push(NEWLINE)
          break
        case RETURN:
          if ((oflag & OFLAG.ONOCR) !== 0 && this.column === 0) break
          if ((oflag & OFLAG.OCRNL) !== 0) {
            out.push(NEWLINE)
            if ((oflag & OFLAG.ONLRET) !== 0) this.column = 0
          } else { out.push(RETURN); this.column = 0 }
          break
        case TAB: {
          const spaces = 8 - (this.column % 8)
          if ((oflag & OFLAG.TABDLY) === OFLAG.TAB3) for (let at = 0; at < spaces; at++) out.push(SPACE)
          else out.push(TAB)
          this.column += spaces
          break
        }
        case BACKSPACE:
          if (this.column > 0) this.column--
          out.push(BACKSPACE)
          break
        default: {
          const sent = (oflag & OFLAG.OLCUC) !== 0 && byte >= 97 && byte <= 122 ? byte - 32 : byte
          out.push(sent)
          const control = byte < SPACE || byte === 0x7f
          if (!control && !((iflag & IFLAG.IUTF8) !== 0 && (byte & 0xc0) === 0x80)) this.column++
        }
      }
    }
    return new Uint8Array(out)
  }
}
