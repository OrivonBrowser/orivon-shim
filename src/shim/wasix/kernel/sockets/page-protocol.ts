// What is said over the MessagePort of a Unix socket path that the page serves (`inPage.sockets`). One port carries every
// connection to its path; the kernel numbers the connections and the files that travel with their bytes. The kernel
// knows no protocol: it hands on bytes and files.

/** Kernel to server. */
export type FromHost =
  | { readonly type: 'open', readonly connection: number, readonly pid: number }
  /** One `sendmsg`, never split or joined where it carries files. */
  | { readonly type: 'data', readonly connection: number, readonly bytes: Uint8Array, readonly files: readonly PassedFile[] }
  | { readonly type: 'close', readonly connection: number }
  /** The program mapped, moved, resized or unmapped a passed memory file. */
  | { readonly type: 'mapped', readonly file: number, readonly views: readonly MemoryView[] }
  | { readonly type: 'resized', readonly file: number, readonly size: number }
  /** The answer to `read`: a copy of what the file holds there, shorter where the file ends, empty for a file not held. */
  | { readonly type: 'bytes', readonly file: number, readonly offset: number, readonly bytes: Uint8Array }
  /** The program has read this many more bytes of what the server sent; said only for a connection that asked (`report`). */
  | { readonly type: 'drained', readonly connection: number, readonly bytes: number }

/** Server to kernel. */
export type ToHost =
  /** `report`: from now on say what the program reads of this connection, for a server that drops what is not read. */
  | { readonly type: 'data', readonly connection: number, readonly bytes: Uint8Array, readonly files: readonly SentFile[], readonly report?: boolean }
  /** Room again: the kernel holds a writer once `UNTAKEN_LIMIT` bytes are not yet taken. */
  | { readonly type: 'taken', readonly connection: number, readonly bytes: number }
  | { readonly type: 'close', readonly connection: number }
  | { readonly type: 'release', readonly file: number }
  /** For a memory file that was never mapped, so has no view to read it through. At most `READ_MOST` bytes. */
  | { readonly type: 'read', readonly file: number, readonly offset: number, readonly length: number }

export type PassedFile =
  | { readonly file: number, readonly kind: 'memory', readonly size: number, readonly views: readonly MemoryView[] }
  /**
   * The writer posts `Uint8Array`s on `port`, null for the end; the reader posts back the number of bytes it has taken, or
   * false once nobody reads (page-pipes.ts). `end` is the one the program passed.
   */
  | { readonly file: number, readonly kind: 'pipe', readonly end: 'read' | 'write', readonly port: MessagePort }
  | { readonly file: number, readonly kind: 'other' }

export type SentFile =
  /** Arrives as a sealed memfd. */
  | { readonly kind: 'memory', readonly bytes: Uint8Array }
  /** `end` is the one the program is given. */
  | { readonly kind: 'pipe', readonly end: 'read' | 'write', readonly port: MessagePort }

/** Bytes [offset, offset + length) of the file are at `address` of `memory`, which is shared and can grow: `memory.grow(0)` first. */
export interface MemoryView { readonly memory: WebAssembly.Memory, readonly address: number, readonly offset: number, readonly length: number }

/** A path the page serves and the kernel's end of its port. */
export interface PageSocket { readonly path: string, readonly port: MessagePort }

export const UNTAKEN_LIMIT = 256 * 1024
export const READ_MOST = 16 * 1024 * 1024
