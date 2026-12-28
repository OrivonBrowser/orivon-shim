// The text of one session's header fields. nghttp2 keeps one buffer for a field of its HPACK table however often a
// peer refers to it, and the glue gives only its address, so the string made from it is kept and given again: a
// reference of one byte then costs a pointer, not another copy of the field, as under Node.

/** Shorter text takes no more memory as a copy than as a reference. */
const SHARED_FROM = 16
/** The text kept by a session, in characters; past it the record starts again. */
const KEPT_CHARS = 1 << 20
/** What a kept text counts for beside its characters, so that many short ones are bounded too. */
const ENTRY_CHARS = 64

export class HeaderText {
  private readonly kept = new Map<number, string>()
  private chars = 0

  /** The `length` bytes at `pointer` of `heap`, read by `decode` unless the same bytes there were read before. */
  read (heap: Uint8Array, pointer: number, length: number, decode: (pointer: number, length: number) => string): string {
    if (length < SHARED_FROM) return decode(pointer, length)
    const held = this.kept.get(pointer)
    if (held !== undefined && held.length === length && matches(held, heap, pointer)) return held
    const text = decode(pointer, length)
    if (held !== undefined) this.chars -= held.length + ENTRY_CHARS
    if (this.chars + length + ENTRY_CHARS > KEPT_CHARS) { this.kept.clear(); this.chars = 0 }
    this.chars += length + ENTRY_CHARS
    this.kept.set(pointer, text)
    return text
  }
}

/** A buffer that was freed is given out again, so the address alone does not say the bytes are the same. */
function matches (text: string, heap: Uint8Array, pointer: number): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) !== heap[pointer + i]) return false
  return true
}
