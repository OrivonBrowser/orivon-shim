// Wasmer's own WASIX tests (`lib/wasix/tests/wasm_tests/` of its repository),
// built as its harness builds them and run under `wasmer run`, the reference,
// or under this host. The tests are not in this repository.
//
//   ORIVON_WASIX_TESTS=<wasm_tests folder> node scripts/wasix-suite.mjs --out <folder> \
//     [--build] [--run wasmer|host] [--host <checkout>] [--only <area or area/name>]... [--jobs <n>] [--resume]
//
// The same folder variable may name musl's libc-test or the Open POSIX Test
// Suite instead (`wasix-suite-upstream.mjs`); give each its own `--out`.
//
// `--build [<folder>]` compiles with `wasixcc` and `wasix++` found on PATH into
// <folder>/build. `--run` writes <folder>/wasmer.json or host.json and prints
// the failures: the command, the first difference, the end of stderr. `--run
// host` uses `scripts/wasix-run.mjs` of this checkout, or of `--host`, and
// counts only what `--run wasmer` passed. A run that was cut off goes on with
// `--resume`, which leaves the recorded results.
//
// A Rust test is built as the harness builds it, with the `cargo` and `rustc`
// found on PATH: `cargo wasix` (cargo-wasix and its toolchain) and `rustc
// --target=wasm32-wasip1`, whose configurations are named `<test>+wasip1`.

import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { parseSource, sourcesOf, testFolders } from './wasix-suite-directives.mjs'
import { upstreamPrograms } from './wasix-suite-upstream.mjs'

const ENGINE = 'cranelift'
const BUILD_TIMEOUT = 300_000
const RUN_TIMEOUT = { wasmer: 60_000, host: 30_000 }
const KEPT = 4000

// `--build` alone and `--build <folder>` are both written.
const argv = process.argv.slice(2)
const at = argv.indexOf('--build')
if (at >= 0 && argv[at + 1] !== undefined && !argv[at + 1].startsWith('--')) argv.splice(at, 2, '--build', '--out', argv[at + 1])
const { values: options } = parseArgs({
  args: argv,
  options: {
    build: { type: 'boolean' },
    run: { type: 'string' },
    host: { type: 'string' },
    out: { type: 'string' },
    only: { type: 'string', multiple: true },
    jobs: { type: 'string' },
    resume: { type: 'boolean' }
  }
})

const fail = (message) => { console.error(message); process.exit(2) }
const TESTS = process.env.ORIVON_WASIX_TESTS ?? fail('set ORIVON_WASIX_TESTS to the wasm_tests folder of a Wasmer checkout')
const OUT = resolve(options.out ?? process.env.ORIVON_WASIX_SUITE_OUT ?? fail('name an out folder with --out'))
const JOBS = Math.min(Number(options.jobs ?? 4), availableParallelism())
if (options.run !== undefined && options.run !== 'wasmer' && options.run !== 'host') fail('--run takes wasmer or host')

/** Every program of the suite that the filter keeps. */
function suite () {
  const only = options.only ?? []
  const kept = test => only.length === 0 || only.some(o => test === o || test.startsWith(`${o}/`))
  const upstream = upstreamPrograms(TESTS)
  if (upstream !== undefined) return upstream.filter(p => kept(p.test)).map(p => ({ ...p, dir: join(OUT, 'build', p.test) }))
  const programs = []
  for (const test of testFolders(TESTS)) {
    if (!kept(test)) continue
    const folder = join(TESTS, test)
    for (const source of sourcesOf(folder)) {
      const id = `${test}/${source.name}`
      try {
        const parsed = parseSource(folder, source)
        const dir = join(OUT, 'build', test, `@${source.name}`)
        if (source.kind !== 'rust') { programs.push({ id, test, folder, source, ...parsed, dir }); continue }
        const crate = source.file === 'Cargo.toml'
        for (const toolchain of parsed.toolchains ?? (crate ? ['wasix'] : ['wasix', 'wasip1'])) {
          const suffix = toolchain === 'wasix' ? '' : `+${toolchain}`
          programs.push({ id: `${id}${suffix}`, test, folder, source, ...parsed, toolchain, dir: `${dir}${suffix}` })
        }
      } catch (error) {
        programs.push({ id, test, folder, source, broken: error.message })
      }
    }
  }
  return programs
}

/** Runs a command in its own process group, so a timeout ends all it started. */
function execute (command, args, { cwd, env, stdin, timeout }) {
  return new Promise((done) => {
    const started = Date.now()
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = []
    const err = []
    let timedOut = false
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
    const timer = setTimeout(() => { timedOut = true; kill() }, timeout)
    child.stdout.on('data', d => { out.push(d) })
    child.stderr.on('data', d => { err.push(d) })
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
    const finish = (code, signal) => {
      clearTimeout(timer)
      done({ code, signal, timedOut, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), ms: Date.now() - started })
    }
    child.on('error', error => { err.push(Buffer.from(error.message)); finish(127, null) })
    child.on('exit', () => { setTimeout(() => { kill(); child.stdout.destroy(); child.stderr.destroy() }, 2000).unref() })
    child.on('close', finish)
  })
}

async function pool (items, work) {
  let next = 0
  await Promise.all(Array.from({ length: JOBS }, async () => {
    while (next < items.length) await work(items[next++])
  }))
}

const readJson = path => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
// Renamed into place: a run killed while it writes leaves the last whole record.
const writeJson = (path, data) => {
  writeFileSync(`${path}.part`, JSON.stringify(Object.fromEntries(Object.entries(data).sort()), null, 1) + '\n')
  renameSync(`${path}.part`, path)
}

async function build (programs) {
  const results = readJson(join(OUT, 'build.json'))
  // One whose every configuration Wasmer ignores is not worth a compiler.
  const wanted = programs.filter(p => p.dir !== undefined && p.configs.some(c => c.ignored === undefined))
  const left = options.resume === true ? wanted.filter(p => results[p.id] === undefined) : wanted
  await pool(left, async (program) => {
    rmSync(program.dir, { recursive: true, force: true })
    // An upstream program includes its neighbours, so it compiles where it is.
    const upstream = program.source.kind === 'upstream'
    mkdirSync(upstream ? program.dir : dirname(program.dir), { recursive: true })
    if (!upstream) cpSync(program.folder, program.dir, { recursive: true, verbatimSymlinks: true })
    const env = {
      ...process.env,
      ...program.buildEnv,
      WASMER_BACKEND: ENGINE,
      WASMER_ARCH: process.arch === 'arm64' ? 'aarch64' : 'x86_64',
      WASIXCC_DISCARD_UNSUPPORTED_FLAGS: 'yes'
    }
    const path = join(upstream ? program.folder : program.dir, program.source.file)
    let command = env.CC ?? 'wasixcc'
    let args = [path, ...(program.source.args ?? []), '-o', 'main']
    if (program.source.kind === 'sh') [command, args] = ['bash', [path]]
    if (program.source.kind === 'cpp') command = env.CXX ?? 'wasix++'
    if (program.source.kind === 'sh') Object.assign(env, { CC: 'wasixcc', CXX: 'wasix++' })
    if (program.source.kind === 'rust') [command, args] = rustCommand(program, env)
    // A library is position-independent code, which only the build with exceptions makes.
    if (program.source.library !== undefined) delete env.WASIXCC_WASM_EXCEPTIONS
    const library = program.source.library === undefined ? undefined : await buildLibrary(program, env)
    if (library !== undefined) {
      Object.assign(env, { WASIXCC_PIC: 'yes', WASIXCC_MODULE_KIND: 'dynamic-main' })
      if (program.source.library.linked) args = [...args, library.path]
    }
    const built = await execute(command, args, { cwd: program.dir, env, stdin: '', timeout: BUILD_TIMEOUT })
    const result = library?.failed ?? built
    if (program.toolchain === 'wasix' && result.code === 0) keepArtifact(program)
    rmSync(join(program.dir, 'target'), { recursive: true, force: true })
    const ok = result.code === 0 && existsSync(join(program.dir, 'main'))
    results[program.id] = ok ? { ok, ms: result.ms } : { ok, ms: result.ms, log: (result.stdout + result.stderr).slice(-KEPT) }
    writeJson(join(OUT, 'build.json'), results)
    if (!ok) console.log(`BUILD FAILED ${program.id}\n${(result.stdout + result.stderr).slice(-800)}`)
  })
  writeJson(join(OUT, 'build.json'), results)
  const built = wanted.filter(p => results[p.id]?.ok === true).length
  console.log(`built ${built} of ${wanted.length}`)
}

/** The library a program loads, at each place it looks for one. */
async function buildLibrary (program, env) {
  const { file, at } = program.source.library
  const [first, ...others] = at.map(path => join(program.dir, path))
  mkdirSync(dirname(first), { recursive: true })
  const result = await execute(env.CC ?? 'wasixcc', ['-shared', join(program.folder, file), ...program.source.args.filter(a => a.startsWith('-')), '-o', first],
    { cwd: program.dir, env: { ...env, WASIXCC_PIC: 'yes', WASIXCC_MODULE_KIND: 'shared-library' }, stdin: '', timeout: BUILD_TIMEOUT })
  for (const path of others) {
    mkdirSync(dirname(path), { recursive: true })
    if (result.code === 0) cpSync(first, path)
  }
  return { path: first, ...(result.code === 0 ? {} : { failed: result }) }
}

/** The compiler a Rust program takes, as the harness runs it. */
function rustCommand (program, env) {
  if (program.toolchain === 'wasip1') return ['rustc', ['--target=wasm32-wasip1', '-o', 'main', join(program.dir, program.source.file)]]
  if (program.source.file !== 'Cargo.toml') {
    writeFileSync(join(program.dir, 'Cargo.toml'), `[package]
name = "main"
version = "0.0.0"
edition = "2021"

[[bin]]
name = "main"
path = "${program.source.file}"

# Older cargo-wasix cannot read the line-tables-only debug newer Cargo picks.
[profile.dev]
debug = 1

[workspace]
`)
  }
  env.CARGO_TARGET_DIR = join(program.dir, 'target')
  return ['cargo', ['wasix', 'build']]
}

/** Puts what `cargo wasix` built where every other program is left. */
function keepArtifact (program) {
  const manifest = readFileSync(join(program.dir, 'Cargo.toml'), 'utf8')
  const name = /\[\[bin\]\][^[]*?\nname\s*=\s*"([^"]+)"/.exec(manifest)?.[1] ?? /\nname\s*=\s*"([^"]+)"/.exec(`\n${manifest}`)?.[1]
  const built = join(program.dir, 'target/wasm32-wasmer-wasi/debug', `${name}.wasm`)
  if (existsSync(built)) cpSync(built, join(program.dir, 'main'))
}

/** The folders one configuration mounts, by the path the program sees. */
function mountsOf (config, guest, runDir, temporary) {
  const mounts = new Map()
  if (config.defaultMappedDirectories) for (const path of [guest, '/lib', '/data']) mounts.set(path, runDir)
  for (const [host, path] of config.mapped) {
    if (host === '$temp') {
      const dir = mkdtempSync(join(tmpdir(), 'wasix-temp-'))
      temporary.push(dir)
      mounts.set(path, dir)
    } else mounts.set(path, isAbsolute(host) ? host : join(runDir, host))
  }
  return mounts
}

/**
 * Puts the mounts in the folder that is this host's `/`: it takes one folder, so
 * another mount of the same content is a link to it. `/dev` is the host's own.
 */
function layOut (root, mounts, runDir) {
  for (const [path, host] of mounts) {
    const at = join(root, path)
    if (at === runDir || path === '/dev') continue
    mkdirSync(dirname(at), { recursive: true })
    rmSync(at, { recursive: true, force: true })
    if (host.startsWith(runDir)) symlinkSync(relative(dirname(at), host) || '.', at)
    else mkdirSync(at)
  }
}

/** The command line of one configuration, with its folders mounted as the harness mounts them. */
function commandOf (target, config, { root, guest, runDir }, temporary) {
  const mounts = mountsOf(config, guest, runDir, temporary)
  let program = 'main'
  if (config.programName !== undefined) {
    program = config.programName
    cpSync(join(runDir, 'main'), join(runDir, program))
  }
  const argv0 = config.programName ?? `${guest}/${program}`
  const cwd = config.currentDirectory ?? (config.defaultMappedDirectories ? guest : undefined)
  const flags = [
    ...(cwd === undefined ? [] : ['--cwd', cwd]),
    ...config.env.flatMap(([key, value]) => ['--env', `${key}=${value}`])
  ]
  if (target.name === 'wasmer') {
    const volumes = [...mounts].flatMap(([path, host]) => ['--volume', `${host}:${path}`])
    return [target.command, ['run', '--net', ...volumes, ...flags, argv0, '--', ...config.args]]
  }
  layOut(root, mounts, runDir)
  return [process.execPath, [target.script, '--dir', root, '--argv0', argv0, ...flags, join(runDir, program), ...config.args]]
}

const lines = text => { const t = text.trim(); return t === '' ? [] : t.split('\n').map(l => l.replace(/\r$/, '')) }

/** The first way a run differs from what the test expects, or undefined. */
function difference (config, result, runDir) {
  if (result.timedOut) return 'timed out'
  const code = result.code ?? `signal ${result.signal}`
  if (config.mustFail ? code === 0 : code !== config.exitCode) return `exit code ${code}, expected ${config.mustFail ? 'non-zero' : config.exitCode}`
  for (const [stream, expected] of [['stdout', config.stdout], ['stderr', config.stderr]]) {
    if (expected.length === 0) continue
    const got = lines(result[stream])
    for (let i = 0; i < Math.max(got.length, expected.length); i++) {
      if (got[i] !== expected[i]) return `${stream} line ${i + 1}: ${JSON.stringify(got[i] ?? '<end>').slice(0, 200)}, expected ${JSON.stringify(expected[i] ?? '<end>').slice(0, 200)}`
    }
  }
  for (const [path, expected] of config.expectedFiles) {
    let content
    try { content = readFileSync(join(runDir, path), 'utf8') } catch { return `file ${path} is missing` }
    if (content !== expected) return `file ${path} holds ${JSON.stringify(content.slice(0, 200))}, expected ${JSON.stringify(expected)}`
  }
}

function skipReason (program, config, built) {
  if (program.broken !== undefined) return `directives: ${program.broken}`
  if (config.ignored !== undefined) return `ignored by Wasmer: ${config.ignored}`
  const skipped = config.skippedEngines.find(([engine]) => engine === ENGINE)
  if (skipped !== undefined) return `skipped by Wasmer on ${ENGINE}: ${skipped[1]}`
  if (built[program.id] === undefined) return 'not built yet'
}

async function run (programs, target) {
  const file = join(OUT, `${target.name}.json`)
  const results = readJson(file)
  const built = readJson(join(OUT, 'build.json'))
  const jobs = programs.flatMap(program => (program.configs ?? [undefined]).map(config => ({ program, config, id: config === undefined ? program.id : `${program.id}:${config.name}` })))
  if (options.resume !== true) for (const id of Object.keys(results)) if (programs.some(p => id.startsWith(`${p.id}:`))) delete results[id]
  // Written after each program, so a run that is killed keeps what it measured.
  const record = () => writeJson(file, results)
  // What the reference does not pass is not this host's to pass, and costs a timeout.
  const reference = target.name === 'host' ? readJson(join(OUT, 'wasmer.json')) : {}
  await pool(jobs.filter(j => results[j.id] === undefined), async ({ program, config, id }) => {
    const skip = skipReason(program, config, built) ??
      (reference[id] !== undefined && reference[id].status !== 'pass' ? 'wasmer does not pass it' : undefined)
    if (skip !== undefined) { results[id] = { status: 'skip', reason: skip }; return }
    if (!built[program.id].ok) { results[id] = { status: 'fail', reason: 'does not build' }; return }
    const temporary = []
    // Wasmer shows the folder at its own path, so that path must hold no link.
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'wasix-run-')))
    temporary.push(root)
    const guest = target.name === 'wasmer' ? root : '/app'
    const runDir = target.name === 'wasmer' ? root : join(root, 'app')
    const scrub = text => text.replaceAll(root, '$RUN')
    try {
      cpSync(program.dir, runDir, { recursive: true, verbatimSymlinks: true })
      for (const [path, content] of config.prefilled) writeFileSync(join(runDir, path), content)
      const [command, args] = commandOf(target, config, { root, guest, runDir }, temporary)
      const result = await execute(command, args, { cwd: runDir, env: process.env, stdin: config.stdin ?? '', timeout: RUN_TIMEOUT[target.name] })
      const reason = difference(config, result, runDir)
      results[id] = reason === undefined
        ? { status: 'pass', ms: result.ms }
        : {
            status: 'fail',
            reason,
            ms: result.ms,
            command: scrub([command, ...args].join(' ')),
            stdout: scrub(result.stdout.slice(-KEPT)),
            stderr: scrub(result.stderr.slice(-KEPT))
          }
    } catch (error) {
      results[id] = { status: 'fail', reason: `the suite could not run it: ${error.message}` }
    } finally {
      for (const dir of temporary) rmSync(dir, { recursive: true, force: true })
      record()
    }
  })
  record()
  report(target, results, jobs.map(j => j.id))
}

function report (target, results, ids) {
  const reference = target.name === 'host' ? readJson(join(OUT, 'wasmer.json')) : undefined
  const counted = ids.filter(id => results[id].status !== 'skip' && (reference === undefined || reference[id]?.status === 'pass'))
  const failed = counted.filter(id => results[id].status === 'fail')
  for (const id of failed) {
    const { reason, command, stderr } = results[id]
    const tail = (stderr ?? '').trim().split('\n').filter(l => !/^\s+at /.test(l)).slice(-6).join('\n    ')
    console.log(`FAIL ${id}: ${reason}${command === undefined ? '' : `\n  ${command}`}${tail === '' ? '' : `\n    ${tail}`}`)
  }
  const skipped = ids.filter(id => results[id].status === 'skip').length
  console.log(`${target.name}: ${counted.length - failed.length} of ${counted.length} pass${reference === undefined ? '' : ' of those Wasmer passes'}; ${skipped} skipped`)
}

mkdirSync(OUT, { recursive: true })
const programs = suite()
if (options.build === true) await build(programs)
if (options.run === 'wasmer') await run(programs, { name: 'wasmer', command: process.env.WASMER ?? 'wasmer' })
if (options.run === 'host') {
  const checkout = resolve(options.host ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
  const script = join(checkout, 'scripts', 'wasix-run.mjs')
  if (!existsSync(script)) fail(`${script} is not there`)
  await run(programs, { name: 'host', script })
}
