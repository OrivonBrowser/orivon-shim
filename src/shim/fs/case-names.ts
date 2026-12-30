// Which names a disk that takes `A` for `a` may take for one, and the name a file is kept under where its own would meet
// another's. No table is kept: what a folder lists says it all.

import { bytesOfText, textOfBytes } from './name-bytes.js'

const ASCII = /^[\x00-\x7f]*$/
/** What HFS+ leaves out of a comparison. */
const IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g

/**
 * Two names with one key may meet on a disk. It takes more together than any one system does (the case of Windows and of
 * macOS, and a letter's composed and decomposed forms): two names kept apart for nothing are still two files.
 */
export function meetingKey (name: string): string {
  if (ASCII.test(name)) return name.toLowerCase()
  return name.replace(IGNORED, '').normalize('NFD').toLowerCase().toUpperCase().normalize('NFD').toLowerCase()
}

/**
 * Whether the disk may take `name` for a file that `meetingKey` tells from it, or that no folder lists: it may know more of
 * the letters past ASCII, and Windows gives a file with a long name a short one too (`LONGNA~1.TXT`).
 */
export const mayMeetUnseen = (name: string): boolean => !ASCII.test(name) || /~\d/.test(name)

const MOVED = 0xf000
/** What ends a name kept apart. No other name ends in one of these alone: there it stands before the character it quotes. */
export const APART = '\uf000'

/**
 * `disk`, a name as disk-names.ts keeps it, as it is kept beside one it would meet: every capital, and each byte of what is
 * not ASCII, at U+F000 plus its code, so that what is left is the same in every case and form; and the mark at the end.
 */
export function apartSegment (disk: string): string {
  let out = ''
  for (const each of disk) {
    const code = each.codePointAt(0) as number
    if (code >= 0x41 && code <= 0x5a) out += String.fromCharCode(MOVED + code)
    else if (code < 0x80 || (code >= MOVED && code <= MOVED + 0xff) || (code >= 0xd800 && code <= 0xdfff)) out += each
    else for (const byte of bytesOfText(each)) out += String.fromCharCode(MOVED + byte)
  }
  return out + APART
}

/** The characters whose bytes were moved one by one: together they are UTF-8 again. */
export const joinedBytes = (name: string): string => name.replace(/[\udc80-\udcff]+/g, (run) => textOfBytes(bytesOfText(run)))
