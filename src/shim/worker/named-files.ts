// The files a page holds open for its threads under a name of their own (by-name.ts), given back for a moment: Windows
// refuses to put a file in the place of one that is open, and a page that holds a database whole commits so
// (sqlite/page-database-files.ts). Each is opened again, by its name, when its thread next asks something of it.
//
// Kept on `globalThis`: a page may have the shim in several bundles.

const KEY = Symbol.for('orivon.shim.named-files')
type GiveBack = (path: string) => boolean
const holder = globalThis as unknown as Record<symbol, Set<GiveBack> | undefined>

/** One spelling of a path under the app's files. */
const spelled = (path: string): string => path.split('/').filter((part) => part !== '' && part !== '.').join('/')

/** A server of a thread's calls says how it gives back what it holds for it; answers what takes that back. */
export function holdsNamedFiles (each: (is: (path: string) => boolean) => boolean): () => void {
  const giveBack: GiveBack = (path) => each((other) => spelled(other) === spelled(path))
  const all = holder[KEY] ??= new Set()
  all.add(giveBack)
  return () => { all.delete(giveBack) }
}

/** Gives back every open file of the name `path` that this page holds for a thread; false where there is none. */
export function giveBackNamed (path: string): boolean {
  let any = false
  for (const giveBack of holder[KEY] ?? []) any = giveBack(path) || any
  return any
}
