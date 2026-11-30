/**
 * Keeps `src/contracts/` the copy of Orivon's API types the shim is built against.
 *
 *   node scripts/sync-contracts.mjs <orivon checkout> [--commit <sha>]
 *   node scripts/sync-contracts.mjs --check
 *
 * The first form copies every non-test file of `src/contracts/` as it stood at
 * `<sha>` (the checkout's `origin/main` when none is given) and writes
 * `SOURCE.json`: the commit, when it was copied and the sha256 of each file. A
 * commit that is not an ancestor of the checkout's `origin/main` is refused, so a
 * copy never names work that was not merged. Files the commit no longer has are
 * removed.
 *
 * It runs `git` and `tar`, which Windows 10 and later ship.
 *
 * `--check` needs no checkout. It hashes what is on disk and fails on any
 * difference from `SOURCE.json`: an edited file, an extra one, a missing one. A
 * hand edit of the copy is an edit that the next sync would erase.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { isInvokedDirectly } from './cli.mjs'

export const REPOSITORY = 'https://github.com/OrivonBrowser/orivon-mvp'
const CONTRACTS = 'src/contracts'
const ROOT = fileURLToPath(new URL('../', import.meta.url))

/** A test of Orivon's contracts: it runs against Orivon's own tree and does not travel. */
function isTestFile (path) {
  return path.split('/').includes('tests') || /\.test\.[cm]?[jt]s$/.test(path)
}

const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

/** Every file under `dir`, as forward-slashed paths relative to `base`, sorted. */
function listFiles (dir, base = dir) {
  const found = []
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...listFiles(full, base))
    else found.push(relative(base, full).split(sep).join('/'))
  }
  return found.sort()
}

/** `{ "src/contracts/<file>": "sha256:..." }` for every file under `<root>/src/contracts`. */
export function hashContracts (root) {
  const hashes = {}
  for (const file of listFiles(join(root, CONTRACTS))) {
    hashes[`${CONTRACTS}/${file}`] = sha256(readFileSync(join(root, CONTRACTS, file)))
  }
  return hashes
}

/**
 * What differs between `SOURCE.json` and the files on disk.
 * @param {string} root The repository root.
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkContracts (root) {
  let recorded
  try {
    recorded = JSON.parse(readFileSync(join(root, 'SOURCE.json'), 'utf8')).files
  } catch (err) {
    return { ok: false, problems: [`SOURCE.json cannot be read: ${err.message}`] }
  }
  const actual = hashContracts(root)
  const problems = []
  for (const [file, hash] of Object.entries(recorded ?? {})) {
    if (actual[file] === undefined) problems.push(`missing: ${file}`)
    else if (actual[file] !== hash) problems.push(`changed: ${file}`)
  }
  for (const file of Object.keys(actual)) {
    if (recorded?.[file] === undefined) problems.push(`extra: ${file}`)
  }
  return { ok: problems.length === 0, problems }
}

function git (checkout, args, options = {}) {
  return execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim()
}

/**
 * Copies `src/contracts/` at `commit` of the Orivon checkout into `root`, writes `SOURCE.json`.
 * @returns {{ commit: string, files: string[], removed: string[] }}
 */
export function syncContracts (root, checkout, requested) {
  const resolveCommit = (name) => {
    try {
      return git(checkout, ['rev-parse', '--verify', `${name}^{commit}`])
    } catch {
      throw new Error(`${name} is not a commit of ${checkout}`)
    }
  }
  const head = resolveCommit('origin/main')
  const commit = requested === undefined ? head : resolveCommit(requested)
  try {
    git(checkout, ['merge-base', '--is-ancestor', commit, head])
  } catch {
    throw new Error(`${commit} is not an ancestor of origin/main (${head}) in ${checkout}: a copy may only name merged work`)
  }

  const scratch = mkdtempSync(join(tmpdir(), 'orivon-contracts-'))
  try {
    const archive = join(scratch, 'contracts.tar')
    execFileSync('git', ['-C', checkout, 'archive', '--format=tar', '-o', archive, commit, CONTRACTS])
    execFileSync('tar', ['-xf', archive, '-C', scratch])
    const upstream = listFiles(join(scratch, CONTRACTS)).filter((file) => !isTestFile(file))

    const target = join(root, CONTRACTS)
    const removed = listFiles(target).filter((file) => !upstream.includes(file))
    for (const file of removed) rmSync(join(target, file))
    for (const file of upstream) {
      mkdirSync(dirname(join(target, file)), { recursive: true })
      writeFileSync(join(target, file), readFileSync(join(scratch, CONTRACTS, file)))
    }
    pruneEmptyDirectories(target)

    const source = { repository: REPOSITORY, commit, syncedAt: new Date().toISOString(), files: hashContracts(root) }
    writeFileSync(join(root, 'SOURCE.json'), `${JSON.stringify(source, null, 2)}\n`)
    return { commit, files: upstream, removed }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** A directory the removals emptied. */
function pruneEmptyDirectories (dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const full = join(dir, entry.name)
    pruneEmptyDirectories(full)
    if (readdirSync(full).length === 0) rmSync(full, { recursive: true })
  }
}

function usage () {
  console.error('usage: node scripts/sync-contracts.mjs <orivon checkout> [--commit <sha>]\n       node scripts/sync-contracts.mjs --check')
  process.exit(2)
}

if (isInvokedDirectly(import.meta.url)) {
  const { values, positionals } = parseArgs({ options: { commit: { type: 'string' }, check: { type: 'boolean' } }, allowPositionals: true })
  if (values.check === true ? positionals.length > 0 || values.commit !== undefined : positionals.length !== 1) usage()

  if (values.check === true) {
    const { ok, problems } = checkContracts(ROOT)
    if (!ok) {
      console.error('\nsrc/contracts/ is not the copy SOURCE.json records:\n')
      for (const problem of problems) console.error(`  ${problem}`)
      console.error('\nRun `node scripts/sync-contracts.mjs <orivon checkout>` to copy it again.\n')
      process.exit(1)
    }
    console.log('src/contracts/ is the copy SOURCE.json records.')
  } else {
    try {
      const { commit, files, removed } = syncContracts(ROOT, resolve(positionals[0] ?? ''), values.commit)
      console.log(`Copied ${files.length} files of src/contracts/ at ${commit}${removed.length > 0 ? `, removed ${removed.join(', ')}` : ''}.`)
    } catch (err) {
      console.error(`\n${err.message}\n`)
      process.exit(1)
    }
  }
}
