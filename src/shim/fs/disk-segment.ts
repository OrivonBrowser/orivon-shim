// One name of a path as the disk keeps it, and back: the rule disk-names.ts describes.

import { APART, apartSegment, joinedBytes } from './case-names.js'

const MOVED = 0xf000
const QUOTE = '\uf000'
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/
const DRIVE = /^[a-zA-Z]:/
const WINDOWS_ONLY = /[<>:"|?*\x01-\x1f]/
/** Whether any segment of a path may need another name: the one look an ordinary path costs. */
export const MAYBE = /[\\\udc80-\udcff\uf000-\uf0ff]|(?:^|\/)(?:(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?=[ ./]|$)|[a-z]:|\s+(?=\/|$))/iu
export const MAYBE_ON_WINDOWS = /[<>:"|?*\x01-\x1f]|[. ](?=\/|$)/u
export const RESERVED = /[\uf000-\uf0ff]/

/**
 * A name of many bytes that are no part of UTF-8, three bytes each in the way above, may not fit where a disk takes 255. Such a name alone, which could
 * not be kept before, begins with this mark and has two of those bytes that follow each other in one character of PAIRS, and one of PAIRS itself quoted.
 */
const PACKED = `${QUOTE}\u4dff`
const PAIRS = 0x4e00
const MOST_ON_DISK = 255
const TWO_RAW = /([\uf080-\uf0ff])([\uf080-\uf0ff])/g

const isPair = (code: number): boolean => code >= PAIRS && code < PAIRS + 0x4000

/** `segment` as the disk keeps it, packed where it has to be. */
function fitting (segment: string): string {
  if (segment.length * 3 <= MOST_ON_DISK || !/[\uf080-\uf0ff]{2}/.test(segment) || new TextEncoder().encode(segment).length <= MOST_ON_DISK) return segment
  // What is quoted already stays apart, whatever follows it.
  return PACKED + segment.split(/(\uf000[^])/).map((part) => part.startsWith(QUOTE)
    ? part
    : part.replace(/[\u4e00-\u8dff]/g, (own) => QUOTE + own).replace(TWO_RAW, (_, one: string, two: string) => String.fromCharCode(PAIRS + ((one.charCodeAt(0) & 0x7f) << 7) + (two.charCodeAt(0) & 0x7f)))).join('')
}

const moved = (code: number): string => String.fromCharCode(MOVED + code)

/** One segment of a path as the disk keeps it. Never `.`, `..`, empty or with a `/` unless it was so. */
export function diskSegment (segment: string, windows: boolean): string {
  if (segment === '' || segment === '.' || segment === '..') return segment
  const parts = segment.split('')
  for (let at = 0; at < parts.length; at++) {
    const code = segment.charCodeAt(at)
    if (code >= 0xdc80 && code <= 0xdcff && !((segment.charCodeAt(at - 1) & 0xfc00) === 0xd800)) parts[at] = moved(code - 0xdc00)
    else if (code >= MOVED && code <= MOVED + 0xff) parts[at] = QUOTE + parts[at]
    else if (code === 0x5c || (windows && WINDOWS_ONLY.test(parts[at] as string))) parts[at] = moved(code)
  }
  const move = (at: number): void => { if (parts[at] === segment[at]) parts[at] = moved(segment.charCodeAt(at)) }
  if (DRIVE.test(segment)) move(1)
  // Windows looks a device up by what is before the first dot, less the spaces that end it.
  const base = (segment.split('.')[0] as string).replace(/[ .]+$/, '')
  if (DEVICE.test(base.toUpperCase())) move(base.length - 1)
  const last = segment.length - 1
  if (parts.join('').trim() === '') {
    if (segment.charCodeAt(last) < 0x80) move(last)
    else parts[0] = QUOTE + parts[0]
  }
  if (windows && (segment[last] === '.' || segment[last] === ' ')) move(last)
  return fitting(parts.join(''))
}

/** The character each moved one stands for, and one that is quoted itself. */
function unmoved (segment: string): string {
  let out = ''
  const packed = segment.startsWith(PACKED)
  for (let at = packed ? PACKED.length : 0; at < segment.length; at++) {
    const code = segment.charCodeAt(at)
    if (code === MOVED && at + 1 < segment.length) out += segment[++at]
    else if (packed && isPair(code)) out += String.fromCharCode(0xdc80 + ((code - PAIRS) >> 7), 0xdc80 + ((code - PAIRS) & 0x7f))
    else if (code > MOVED && code < MOVED + 0x80) out += String.fromCharCode(code - MOVED)
    else if (code >= MOVED + 0x80 && code <= MOVED + 0xff) out += String.fromCharCode(0xdc00 + code - MOVED)
    else out += segment[at]
  }
  return out
}

/** A segment the disk holds, as the program knows it: one this rule did not make stays as it is. `apart`: names kept apart from one they would meet are read back too. */
export function programSegment (segment: string, windows: boolean, apart = false): string {
  if (!RESERVED.test(segment)) return segment
  if (apart && segment.endsWith(APART)) {
    const name = joinedBytes(unmoved(segment.slice(0, -1)))
    if (apartSegment(diskSegment(name, windows)) === segment) return name
  }
  const name = unmoved(segment)
  return diskSegment(name, windows) === segment ? name : segment
}
