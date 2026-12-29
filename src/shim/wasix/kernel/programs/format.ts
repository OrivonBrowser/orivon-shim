// What a file's first bytes make it: a WebAssembly module, a `#!` script, or something no engine here runs.

/** Linux reads the `#!` line from a buffer of 256 bytes and refuses an interpreter the buffer cut short. */
const MAX_SHEBANG_LINE = 256

export interface Shebang {
  readonly interpreter: string
  /** Everything after the interpreter on the line, as one argument. */
  readonly argument: string | undefined
}

export function isWasm (bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d && bytes[4] === 1
}

export function isScript (bytes: Uint8Array): boolean {
  return bytes[0] === 0x23 && bytes[1] === 0x21
}

/** The line of a script, or undefined where the line cannot be used: empty, cut short, or not text. */
export function parseShebang (bytes: Uint8Array): Shebang | undefined {
  const window = bytes.subarray(0, MAX_SHEBANG_LINE)
  let end = window.indexOf(0x0a)
  // With no end in the buffer, Linux cuts the argument at its last byte; an interpreter that was not ended is refused.
  const cut = end < 0 && bytes.length >= MAX_SHEBANG_LINE
  if (end < 0) end = cut ? MAX_SHEBANG_LINE - 1 : window.length
  let line: string
  try {
    line = new TextDecoder('utf-8', { fatal: !cut }).decode(window.slice(2, end))
    if (cut && !/^[ \t]*[^ \t]+[ \t]/.test(line)) return undefined
    line = line.trim()
  } catch {
    return undefined
  }
  const space = line.search(/[ \t]/)
  const interpreter = space < 0 ? line : line.slice(0, space)
  const argument = space < 0 ? '' : line.slice(space).trim()
  if (interpreter === '') return undefined
  return { interpreter, argument: argument === '' ? undefined : argument }
}

/** When a file shipped with a site was changed last: 1 January 1980, as archives made to be the same each time say. At 0 a program takes it for missing: `File.lastModified()` of Java. */
export const SHIPPED_MS = Date.UTC(1980, 0, 1)

/**
 * The mode of a shipped file: a program and a script may be run, as in the package of a Linux program. The file is root's to the
 * program (../vfs/filestat.ts), so what its mode lets its owner read and run it lets everyone.
 */
export const shippedMode = (bytes: Uint8Array, mode?: number): number => mode === undefined ? (isWasm(bytes) || isScript(bytes) ? 0o755 : 0o644) : mode | ((mode >> 6) & 5) * 0o11

const NATIVE_MAGICS: ReadonlyArray<readonly number[]> = [
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x4d, 0x5a], // PE (MZ)
  [0xcf, 0xfa, 0xed, 0xfe], [0xce, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe] // Mach-O
]

/** A program built for a computer's own processor, which an app never runs. */
export function isNative (bytes: Uint8Array): boolean {
  return NATIVE_MAGICS.some((magic) => magic.every((byte, index) => bytes[index] === byte))
}
