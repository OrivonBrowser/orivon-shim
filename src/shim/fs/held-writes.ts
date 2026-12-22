// The bytes of a large write a page made with no helper yet (sync-agent.ts, `writeLarge`). The browser's write is on the
// disk when it returns, but the page's channel cannot read more than 2 MiB of it back and the helper needs a turn of the
// event loop: until it is up, a synchronous read of the file is answered from the bytes the page was given. A leaf.
// README.md, "Large files on the page".

/** Past this, the oldest file's bytes are dropped. */
export const HELD_MAX = 64 * 1024 * 1024

interface Stamp { readonly size: number, readonly mtimeMs: number }
interface Held extends Stamp { readonly bytes: Uint8Array }

const held = new Map<string, Held>()
let total = 0

function drop (path: string): void {
  const entry = held.get(path)
  if (entry === undefined) return
  total -= entry.bytes.length
  held.delete(path)
}

/** Keeps a copy of `data`, written to `path` as `stat` shows it, until `until` settles: with none, until the page's next turn. */
export function holdWritten (path: string, data: Uint8Array, stat: Stamp, until: Promise<unknown> | undefined): void {
  drop(path)
  if (data.length > HELD_MAX) return
  const entry: Held = { bytes: new Uint8Array(data), size: stat.size, mtimeMs: stat.mtimeMs }
  held.set(path, entry)
  total += entry.bytes.length
  for (const oldest of held.keys()) {
    if (total <= HELD_MAX) break
    drop(oldest)
  }
  const release = (): void => {
    // By identity: a rename may have moved it.
    for (const [at, kept] of held) if (kept === entry) drop(at)
  }
  if (until === undefined) setTimeout(release, 0)
  else void until.then(release)
}

/** A copy of what is held for `path`, or `undefined` where nothing is or the file is no longer the one written. */
export function heldBytes (path: string, stat: Stamp): Uint8Array | undefined {
  const entry = held.get(path)
  if (entry === undefined || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) return undefined
  return entry.bytes.slice()
}

/** `from` was renamed to `to`: what was held for either, or for anything under them, goes with it. */
export function heldMoved (from: string, to: string): void {
  if (held.size === 0 || from === to) return
  const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`)
  for (const path of [...held.keys()]) if (under(path, to)) drop(path)
  for (const [path, entry] of [...held]) {
    if (!under(path, from)) continue
    held.delete(path)
    held.set(`${to}${path.slice(from.length)}`, entry)
  }
}
