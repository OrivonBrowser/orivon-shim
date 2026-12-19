// What `fs.copyFile`, `fs.cp` and `fs.cpSync` do, written once and run in two places: against Node's own `fs`, in a
// temporary folder, and against the shim over a real folder. copy-against-node.test.ts holds the shim to what Node
// answers. Every scenario works under `w/` so that the shim, which cannot list the app's root, can list what a copy made.

/** The six calls a scenario needs, over one place to copy in. */
export interface Realm {
  write (path: string, text: string): Promise<void>
  mkdir (path: string): Promise<void>
  symlink (target: string, path: string): Promise<void>
  utimes (path: string, atimeSeconds: number, mtimeSeconds: number): Promise<void>
  /** `fs.promises.cp`, or `fs.cpSync` for `how` `sync`. */
  cp (how: 'promise' | 'sync', src: string, dest: string, options?: unknown): Promise<void>
  /** `fs.promises.copyFile`, or `fs.copyFileSync` for `how` `sync`. */
  copyFile (how: 'promise' | 'sync', src: string, dest: string, mode?: unknown): Promise<void>
  /** What is under `w/`: each path with its kind, a file's text, a link's target and, where asked for, a file's modification time in whole seconds. */
  snapshot (withTimes: boolean): Promise<string[]>
  /** The text of an error or a path with this realm's root written as `<root>`. */
  plain (text: string): string
}

export interface Scenario {
  readonly name: string
  readonly how?: 'promise' | 'sync'
  /** Report the files' modification times in the snapshot. */
  readonly times?: boolean
  setup (realm: Realm): Promise<void>
  run (realm: Realm, how: 'promise' | 'sync', asked: string[]): Promise<void>
}

/** `w/src` holds a file, a folder with a file and a folder two levels down, and an empty folder. */
async function tree (realm: Realm): Promise<void> {
  await realm.mkdir('w/src/sub/deep')
  await realm.mkdir('w/src/empty')
  await realm.write('w/src/top.txt', 'top')
  await realm.write('w/src/sub/mid.txt', 'mid')
  await realm.write('w/src/sub/deep/leaf.txt', 'leaf')
}

async function files (realm: Realm): Promise<void> {
  await realm.mkdir('w')
  await realm.write('w/a.txt', 'new text')
  await realm.write('w/b.txt', 'old longer text')
}

function copy (name: string, src: string, dest: string, options?: unknown, setup: Scenario['setup'] = async (realm) => { await tree(realm); await files(realm) }, extra: Partial<Scenario> = {}): Scenario {
  return { name, setup, run: async (realm, how, asked) => {
    const given = typeof options === 'function' ? (options as (asked: string[]) => unknown)(asked) : options
    await realm.cp(how, src, dest, given)
  }, ...extra }
}

const filtering = (decide: (source: string, destination: string) => boolean | Promise<boolean>) => (asked: string[]) => ({
  recursive: true,
  filter: (source: string, destination: string) => { asked.push(`${source} ${destination}`); return decide(source, destination) }
})

/** A folder, a file and a link of each kind, in `w/links`, for the scenarios on links. */
async function links (realm: Realm, withDangling = true): Promise<void> {
  await tree(realm)
  await files(realm)
  await realm.mkdir('w/links')
  await realm.write('w/links/real.txt', 'the target')
  await realm.mkdir('w/links/realdir')
  await realm.write('w/links/realdir/in.txt', 'inside')
  await realm.symlink('real.txt', 'w/links/rel.lnk')
  await realm.symlink('realdir', 'w/links/dir.lnk')
  await realm.symlink('/orivon/app/w/links/real.txt', 'w/links/abs.lnk')
  if (withDangling) await realm.symlink('missing-target', 'w/links/dangling.lnk')
}

export const SCENARIOS: readonly Scenario[] = [
  copy('a file to a new name', 'w/a.txt', 'w/new.txt'),
  copy('a file to a new folder that is made', 'w/a.txt', 'w/n1/n2/a.txt'),
  copy('a file over a file', 'w/a.txt', 'w/b.txt'),
  copy('a file over a file with force false', 'w/a.txt', 'w/b.txt', { force: false }),
  copy('a file over a file with force false and errorOnExist', 'w/a.txt', 'w/b.txt', { force: false, errorOnExist: true }),
  copy('a file over a file with errorOnExist alone', 'w/a.txt', 'w/b.txt', { errorOnExist: true }),
  copy('a file over a file with the exclusive mode', 'w/a.txt', 'w/b.txt', { mode: 1 }),
  copy('a file over a file with the exclusive mode and force false', 'w/a.txt', 'w/b.txt', { mode: 1, force: false }),
  copy('a file with the clone mode', 'w/a.txt', 'w/c.txt', { mode: 2 }),
  copy('a file with the forced clone mode', 'w/a.txt', 'w/c.txt', { mode: 4 }),
  copy('a folder without recursive', 'w/src', 'w/dst'),
  copy('a folder without recursive into a folder to make', 'w/src', 'w/p/q/dst'),
  copy('a folder recursively', 'w/src', 'w/dst', { recursive: true }),
  copy('a folder recursively into a folder to make', 'w/src', 'w/p/q/dst', { recursive: true }),
  copy('a folder recursively into a folder that exists', 'w/src', 'w/dst', { recursive: true }, async (realm) => {
    await tree(realm)
    await realm.mkdir('w/dst/sub')
    await realm.write('w/dst/top.txt', 'old')
    await realm.write('w/dst/keep.txt', 'kept')
  }),
  copy('a folder recursively over files that exist, force false', 'w/src', 'w/dst', { recursive: true, force: false }, async (realm) => {
    await tree(realm)
    await realm.mkdir('w/dst/sub')
    await realm.write('w/dst/top.txt', 'old')
  }),
  copy('a folder recursively over a file that exists, force false and errorOnExist', 'w/one', 'w/dst', { recursive: true, force: false, errorOnExist: true }, async (realm) => {
    await realm.write('w/one/top.txt', 'new')
    await realm.write('w/dst/top.txt', 'old')
  }),
  copy('a folder over a file', 'w/src', 'w/b.txt', { recursive: true }),
  copy('a file over a folder', 'w/a.txt', 'w/src', { recursive: true }),
  copy('a file onto itself', 'w/a.txt', 'w/a.txt'),
  copy('a file onto itself, spelled another way', 'w/a.txt', 'w/./a.txt'),
  copy('a folder onto itself', 'w/src', 'w/src', { recursive: true }),
  copy('a folder into its own subfolder', 'w/src', 'w/src/sub/copy', { recursive: true }),
  copy('a folder into a folder that does not exist inside it', 'w/src', 'w/src/new/deeper', { recursive: true }),
  copy('a folder to a name that begins like its own', 'w/src', 'w/src-copy', { recursive: true }),
  copy('a folder into its parent', 'w/src/sub', 'w/src/sub-copy', { recursive: true }),
  copy('a folder onto its parent', 'w/src/sub', 'w/src', { recursive: true }),
  copy('a missing source', 'w/missing', 'w/x'),
  copy('a missing source with a filter that refuses', 'w/missing', 'w/x', filtering(() => false)),
  copy('a missing source with a filter that accepts', 'w/missing', 'w/x', filtering(() => true)),
  copy('a destination whose parent is a file', 'w/a.txt', 'w/b.txt/x'),
  copy('a folder with a filter that refuses the first entry', 'w/src', 'w/dst', filtering(() => false)),
  copy('a folder with a filter that keeps part of it', 'w/src', 'w/dst', filtering((source) => !source.endsWith('deep') && !source.endsWith('top.txt'))),
  copy('a folder with a filter that answers a promise', 'w/src', 'w/dst', filtering(async (source) => !source.endsWith('empty'))),
  copy('a file with a filter that refuses it', 'w/a.txt', 'w/x.txt', filtering(() => false)),
  copy('a file onto a file with a filter that refuses it', 'w/a.txt', 'w/b.txt', filtering(() => false)),
  copy('a link to a file', 'w/links/rel.lnk', 'w/out.lnk', undefined, links),
  copy('a link to a file, verbatim', 'w/links/rel.lnk', 'w/out.lnk', { verbatimSymlinks: true }, links),
  copy('a link to a file, dereferenced', 'w/links/rel.lnk', 'w/out.lnk', { dereference: true }, links),
  copy('a link with an absolute target', 'w/links/abs.lnk', 'w/out.lnk', undefined, links),
  copy('a link with an absolute target, dereferenced', 'w/links/abs.lnk', 'w/out.lnk', { dereference: true }, links),
  copy('a link to a folder without recursive', 'w/links/dir.lnk', 'w/out.lnk', undefined, links),
  copy('a link to a folder, dereferenced and recursive', 'w/links/dir.lnk', 'w/out', { dereference: true, recursive: true }, links),
  copy('a link to a folder, recursive', 'w/links/dir.lnk', 'w/out.lnk', { recursive: true }, links),
  copy('a dangling link', 'w/links/dangling.lnk', 'w/out.lnk', undefined, links),
  copy('a dangling link, dereferenced', 'w/links/dangling.lnk', 'w/out.lnk', { dereference: true }, links),
  copy('a folder of links, recursive', 'w/links', 'w/out', { recursive: true }, links),
  copy('a folder of links, recursive and dereferenced', 'w/links', 'w/out', { recursive: true, dereference: true }, async (realm) => { await links(realm, false) }),
  copy('a folder of links, recursive and verbatim', 'w/links', 'w/out', { recursive: true, verbatimSymlinks: true }, links),
  copy('a link over a link that exists', 'w/links/rel.lnk', 'w/links/abs.lnk', undefined, links),
  copy('a link over a file that exists', 'w/links/rel.lnk', 'w/b.txt', undefined, links),
  copy('a file over a link that exists', 'w/a.txt', 'w/links/rel.lnk', undefined, links),
  copy('a link onto itself', 'w/links/rel.lnk', 'w/links/rel.lnk', undefined, links),
  copy('a file through a link, into a folder made through a link', 'w/links/rel.lnk', 'w/links/dir.lnk/copied.txt', undefined, links),
  copy('a folder over a link to a folder', 'w/src', 'w/dirlink', { recursive: true }, async (realm) => {
    await tree(realm)
    await realm.mkdir('w/target-dir')
    await realm.symlink('target-dir', 'w/dirlink')
  }),
  copy('a link to a folder over a folder that exists', 'w/dirlink', 'w/src', { recursive: true }, async (realm) => {
    await tree(realm)
    await realm.mkdir('w/target-dir')
    await realm.symlink('target-dir', 'w/dirlink')
  }),
  copy('a file with its times', 'w/a.txt', 'w/timed.txt', { preserveTimestamps: true }, async (realm) => {
    await files(realm)
    await realm.utimes('w/a.txt', 1_600_000_000, 1_500_000_000)
  }, { times: true }),
  copy('a file without its times', 'w/a.txt', 'w/timed.txt', undefined, async (realm) => {
    await files(realm)
    await realm.utimes('w/a.txt', 1_600_000_000, 1_500_000_000)
  }, { times: true }),
  copy('a file over a file with its times', 'w/a.txt', 'w/b.txt', { preserveTimestamps: true }, async (realm) => {
    await files(realm)
    await realm.utimes('w/a.txt', 1_600_000_000, 1_500_000_000)
    await realm.utimes('w/b.txt', 1_000_000_000, 1_100_000_000)
  }, { times: true }),
  copy('a folder with its times', 'w/src', 'w/dst', { recursive: true, preserveTimestamps: true }, async (realm) => {
    await tree(realm)
    await realm.utimes('w/src/top.txt', 1_600_000_000, 1_500_000_000)
    await realm.utimes('w/src/sub/mid.txt', 1_610_000_000, 1_510_000_000)
    await realm.utimes('w/src/sub', 1_620_000_000, 1_520_000_000)
  }, { times: true }),
  copy('a folder over a folder with its times, force false', 'w/src', 'w/dst', { recursive: true, preserveTimestamps: true, force: false }, async (realm) => {
    await tree(realm)
    await realm.mkdir('w/dst')
    await realm.write('w/dst/top.txt', 'kept')
    await realm.utimes('w/src/top.txt', 1_600_000_000, 1_500_000_000)
    await realm.utimes('w/src/sub/mid.txt', 1_610_000_000, 1_510_000_000)
  }, { times: true }),
  copy('options that are not an object', 'w/a.txt', 'w/x.txt', 'recursive'),
  copy('options that are null', 'w/a.txt', 'w/x.txt', null),
  copy('options that are an array', 'w/a.txt', 'w/x.txt', []),
  copy('recursive that is not a boolean', 'w/a.txt', 'w/x.txt', { recursive: 'yes' }),
  copy('force that is not a boolean', 'w/a.txt', 'w/x.txt', { force: 0 }),
  copy('errorOnExist that is not a boolean', 'w/a.txt', 'w/x.txt', { errorOnExist: 'no' }),
  copy('dereference that is not a boolean', 'w/a.txt', 'w/x.txt', { dereference: 1 }),
  copy('preserveTimestamps that is not a boolean', 'w/a.txt', 'w/x.txt', { preserveTimestamps: null }),
  copy('verbatimSymlinks that is not a boolean', 'w/a.txt', 'w/x.txt', { verbatimSymlinks: {} }),
  copy('dereference and verbatimSymlinks together', 'w/a.txt', 'w/x.txt', { dereference: true, verbatimSymlinks: true }),
  copy('a filter that is not a function', 'w/a.txt', 'w/x.txt', { filter: 1 }),
  copy('a mode out of range', 'w/a.txt', 'w/x.txt', { mode: 9 }),
  copy('a mode that is not a number', 'w/a.txt', 'w/x.txt', { mode: 'x' }),
  copy('a mode that is null', 'w/a.txt', 'w/x.txt', { mode: null }),
  copy('a source that is not a path', 5 as never, 'w/x.txt'),
  copy('a destination that is not a path', 'w/a.txt', undefined as never),
  copy('an empty file', 'w/empty.txt', 'w/empty-copy.txt', undefined, async (realm) => { await files(realm); await realm.write('w/empty.txt', '') }),
  copy('a file over an empty folder', 'w/a.txt', 'w/src/empty', undefined, async (realm) => { await tree(realm); await files(realm) })
]

/** The cases of `copyFile`: the call, its arguments and what the folder holds before. */
export interface CopyFileCase {
  readonly name: string
  readonly times?: boolean
  setup (realm: Realm): Promise<void>
  run (realm: Realm, how: 'promise' | 'sync'): Promise<void>
}

function plainCopyFile (name: string, src: string, dest: string, mode?: unknown, setup: CopyFileCase['setup'] = async (realm) => { await tree(realm); await files(realm) }): CopyFileCase {
  return { name, setup, run: async (realm, how) => { await realm.copyFile(how, src, dest, mode) } }
}

export const COPY_FILE_CASES: readonly CopyFileCase[] = [
  plainCopyFile('a file to a new name', 'w/a.txt', 'w/new.txt'),
  plainCopyFile('a file over a file', 'w/a.txt', 'w/b.txt'),
  plainCopyFile('an empty file', 'w/empty.txt', 'w/empty-copy.txt', undefined, async (realm) => { await files(realm); await realm.write('w/empty.txt', '') }),
  plainCopyFile('a missing source', 'w/missing', 'w/x'),
  plainCopyFile('a folder as the source', 'w/src', 'w/x'),
  plainCopyFile('a folder as the source, over a file that exists', 'w/src', 'w/b.txt'),
  plainCopyFile('a folder as the destination', 'w/a.txt', 'w/src'),
  plainCopyFile('a destination whose folder is missing', 'w/a.txt', 'w/no/such/x'),
  plainCopyFile('a destination whose parent is a file', 'w/a.txt', 'w/b.txt/x'),
  plainCopyFile('the exclusive mode over a file', 'w/a.txt', 'w/b.txt', 1),
  plainCopyFile('the exclusive mode to a new name', 'w/a.txt', 'w/new.txt', 1),
  plainCopyFile('the exclusive mode onto a folder', 'w/a.txt', 'w/src', 1),
  plainCopyFile('the exclusive mode, a missing source and a destination that exists', 'w/missing', 'w/b.txt', 1),
  plainCopyFile('the exclusive mode, a folder source and a destination that exists', 'w/src', 'w/b.txt', 1),
  plainCopyFile('the exclusive mode onto itself', 'w/a.txt', 'w/./a.txt', 1),
  plainCopyFile('the clone mode', 'w/a.txt', 'w/c.txt', 2),
  plainCopyFile('the clone mode over a file', 'w/a.txt', 'w/b.txt', 2),
  plainCopyFile('the exclusive and clone modes', 'w/a.txt', 'w/c.txt', 3),
  plainCopyFile('the exclusive and clone modes over a file', 'w/a.txt', 'w/b.txt', 3),
  plainCopyFile('the forced clone mode', 'w/a.txt', 'w/c.txt', 4),
  plainCopyFile('the forced clone mode over a file', 'w/a.txt', 'w/b.txt', 4),
  plainCopyFile('the forced clone mode onto itself', 'w/a.txt', 'w/./a.txt', 4),
  plainCopyFile('the forced clone mode, a missing source', 'w/missing', 'w/c.txt', 4),
  plainCopyFile('the forced clone mode, a folder source', 'w/src', 'w/c.txt', 4),
  plainCopyFile('the forced clone and exclusive modes', 'w/a.txt', 'w/c.txt', 5),
  plainCopyFile('every mode', 'w/a.txt', 'w/c.txt', 7),
  plainCopyFile('onto itself', 'w/a.txt', 'w/./a.txt'),
  plainCopyFile('a mode of 8', 'w/a.txt', 'w/c.txt', 8),
  plainCopyFile('a mode of -1', 'w/a.txt', 'w/c.txt', -1),
  plainCopyFile('a mode of 1.5', 'w/a.txt', 'w/b.txt', 1.5),
  plainCopyFile('a mode of 3.9', 'w/a.txt', 'w/c.txt', 3.9),
  plainCopyFile('a mode of NaN', 'w/a.txt', 'w/c.txt', Number.NaN),
  plainCopyFile('a mode of Infinity', 'w/a.txt', 'w/c.txt', Infinity),
  plainCopyFile('a mode that is a string', 'w/a.txt', 'w/c.txt', 'x'),
  plainCopyFile('a mode that is a numeric string', 'w/a.txt', 'w/c.txt', '1'),
  plainCopyFile('a mode that is true', 'w/a.txt', 'w/c.txt', true),
  plainCopyFile('a mode that is null', 'w/a.txt', 'w/c.txt', null),
  plainCopyFile('a mode that is an object', 'w/a.txt', 'w/c.txt', {}),
  plainCopyFile('a mode that is a bigint', 'w/a.txt', 'w/c.txt', 1n),
  plainCopyFile('a source that is not a path', 5 as never, 'w/x'),
  plainCopyFile('a destination that is not a path', 'w/a.txt', undefined as never),
  plainCopyFile('a source and a mode that are both wrong', 5 as never, 'w/x', 99),
  plainCopyFile('a missing source and a mode that is wrong', 'w/missing', 'w/x', 99),
  {
    name: 'a source that is a link',
    setup: async (realm) => { await files(realm); await realm.symlink('a.txt', 'w/a.lnk') },
    run: async (realm, how) => { await realm.copyFile(how, 'w/a.lnk', 'w/from-link.txt') }
  },
  {
    name: 'a destination that is a link to a file',
    setup: async (realm) => { await files(realm); await realm.symlink('a.txt', 'w/a.lnk') },
    run: async (realm, how) => { await realm.copyFile(how, 'w/b.txt', 'w/a.lnk') }
  },
  {
    name: 'a source that is a dangling link',
    setup: async (realm) => { await files(realm); await realm.symlink('missing-target', 'w/dangling.lnk') },
    run: async (realm, how) => { await realm.copyFile(how, 'w/dangling.lnk', 'w/x') }
  },
  {
    name: 'a destination that is a dangling link',
    setup: async (realm) => { await files(realm); await realm.symlink('made-by-copy.txt', 'w/dangling.lnk') },
    run: async (realm, how) => { await realm.copyFile(how, 'w/a.txt', 'w/dangling.lnk') }
  },
  {
    name: 'a copy does not carry the times',
    times: true,
    setup: async (realm) => { await files(realm); await realm.utimes('w/a.txt', 1_600_000_000, 1_500_000_000) },
    run: async (realm, how) => { await realm.copyFile(how, 'w/a.txt', 'w/timed.txt') }
  }
]

/** What a scenario left behind and how it ended, as plain text a test compares. */
export interface Outcome {
  readonly ended: string
  readonly tree: readonly string[]
  readonly asked: readonly string[]
}

/** The error of a call as the fields an app reads, with the realm's root written as `<root>`. */
export function describeError (error: unknown, plain: (text: string) => string): string {
  if (!(error instanceof Error)) return `thrown ${plain(String(error))}`
  const fields = error as Error & Record<string, unknown>
  const named = ['name', 'code', 'errno', 'syscall', 'path', 'dest'].filter((key) => fields[key] !== undefined && (key !== 'name' || fields.name !== 'Error'))
  const shown = named.map((key) => `${key}=${typeof fields[key] === 'string' ? plain(String(fields[key])) : String(fields[key])}`)
  return `${shown.join(' ')} | ${plain(error.message)}`
}

export async function outcomeOf (realm: Realm, scenario: Pick<Scenario, 'setup' | 'times'>, run: (asked: string[]) => Promise<void>): Promise<Outcome> {
  await scenario.setup(realm)
  const asked: string[] = []
  let ended = 'ok'
  try {
    await run(asked)
  } catch (error) {
    ended = describeError(error, realm.plain)
  }
  return { ended, tree: await realm.snapshot(scenario.times === true), asked: asked.map(realm.plain).sort() }
}
