// The directives of Wasmer's WASIX tests, read as its harness reads them
// (`lib/wasix/tests/wasm_tests/mod.rs`): `//#Name: value` in C and C++
// sources, `##Name: value` in shell scripts, `Name: value` in a shared
// `.config` file. `wasix-suite.mjs` builds and runs what this returns.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Directories below `root` that hold a test, as paths relative to it. */
export function testFolders (root) {
  const found = []
  const walk = (relative) => {
    const entries = readdirSync(join(root, relative), { withFileTypes: true })
    if (relative !== '' && entries.some(e => isPrimary(e))) found.push(relative)
    for (const entry of entries) {
      if (entry.isDirectory() && !(relative === '' && entry.name === 'build')) walk(relative === '' ? entry.name : `${relative}/${entry.name}`)
    }
  }
  walk('')
  return found.sort()
}

function isPrimary (entry) {
  return ['main.c', 'main.cpp', 'build.sh', 'Cargo.toml'].includes(entry.name) || (entry.isFile() && entry.name.endsWith('.rs'))
}

/** The programs of one test folder: what each is built from. */
export function sourcesOf (folder) {
  const files = readdirSync(folder)
  const scripts = files.filter(f => f.endsWith('.sh')).sort()
  if (scripts.length > 0) return scripts.map(file => ({ file, kind: 'sh', name: file === 'build.sh' ? 'default' : file.slice(0, file.indexOf('.')) }))
  if (existsSync(join(folder, 'Cargo.toml'))) return [{ file: 'Cargo.toml', kind: 'rust', name: 'default' }]
  if (files.includes('main.c')) return [{ file: 'main.c', kind: 'c', name: 'default' }]
  if (files.includes('main.cpp')) return [{ file: 'main.cpp', kind: 'cpp', name: 'default' }]
  return files.filter(f => f.endsWith('.rs')).sort().map(file => ({ file, kind: 'rust', name: file.slice(0, -3) }))
}

export function emptyConfig () {
  return {
    name: 'default',
    abstract: false,
    args: [],
    env: [],
    stdout: [],
    stderr: [],
    mustFail: false,
    exitCode: 0,
    stdin: undefined,
    ignored: undefined,
    skippedEngines: [],
    mapped: [],
    currentDirectory: undefined,
    prefilled: [],
    expectedFiles: [],
    programName: undefined,
    defaultMappedDirectories: true,
    fileSystems: undefined
  }
}

const copy = config => structuredClone(config)

function pair (value, separator, directive) {
  const at = value.indexOf(separator)
  if (at < 0) throw new Error(`${directive} needs "${separator}": ${value}`)
  return [value.slice(0, at), value.slice(at + separator.length)]
}

/**
 * The configurations to run and the environment to build with.
 * @returns {{ configs: object[], buildEnv: Record<string, string>, toolchains: string[] | undefined }}
 */
export function parseSource (folder, source) {
  const prefix = source.kind === 'sh' || source.file === 'Cargo.toml' ? '##' : '//#'
  const state = { config: emptyConfig(), dirty: false, configs: [], byName: new Map(), buildEnv: {}, toolchains: undefined }
  for (const line of readFileSync(join(folder, source.file), 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith(prefix) && trimmed.slice(prefix.length).includes(':')) apply(folder, trimmed.slice(prefix.length), state)
  }
  state.configs.push(state.config)
  const configs = state.configs.filter(c => !c.abstract)
  if (configs.length === 0) throw new Error('no configuration that runs')
  return { configs, buildEnv: state.buildEnv, toolchains: state.toolchains }
}

function apply (folder, text, state) {
  const [rawName, rawValue] = pair(text.trim(), ':', 'directive')
  const name = rawName.trim()
  const value = rawValue.trim()
  if (name === 'Config' || name === 'AbstractConfig') {
    if (state.dirty) {
      state.byName.set(state.config.name, state.configs.length)
      state.configs.push(copy(state.config))
    }
    let own = value
    if (value.includes(':')) {
      const [child, parent] = pair(value, ':', name)
      own = child
      const index = state.byName.get(parent)
      if (index === undefined) throw new Error(`Config ${child} inherits from the unknown ${parent}`)
      state.config = copy(state.configs[index])
    } else state.config = emptyConfig()
    state.config.name = own
    state.config.abstract = name === 'AbstractConfig'
    state.dirty = true
    return
  }
  if (name === 'BuildEnv') {
    const [key, env] = pair(value, '=', name)
    state.buildEnv[key.trim()] = env.trim()
    return
  }
  if (name === 'AbstractConfigFile') {
    for (const line of readFileSync(join(folder, value), 'utf8').split('\n')) {
      const trimmed = line.trim()
      if (trimmed !== '' && !trimmed.startsWith('#')) apply(folder, trimmed, state)
    }
    return
  }
  state.dirty = true
  const config = state.config
  const lines = file => readFileSync(join(folder, file), 'utf8').trim().split('\n').map(l => l.replace(/\r$/, ''))
  switch (name) {
    case 'Args': config.args = value.split(' ').filter(s => s !== ''); break
    case 'ExpectedStdout': config.stdout.push(value); break
    case 'ExpectedStderr': config.stderr.push(value); break
    case 'ExpectedStdoutFile': config.stdout.push(...lines(value)); break
    case 'ExpectedStderrFile': config.stderr.push(...lines(value)); break
    case 'Env': { const [key, env] = pair(value, '=', name); config.env.push([key.trim(), env.trim()]); break }
    case 'MustFail': config.mustFail = value === 'true'; break
    case 'ExpectedExitCode': config.exitCode = Number(value); break
    case 'Ignored': config.ignored = value; break
    case 'SkipEngine': { const [engine, reason] = pair(value, ':', name); config.skippedEngines.push([engine.toLowerCase(), reason]); break }
    case 'MappedDirectory': { const [host, guest] = pair(value, ':', name); config.mapped.push([host, guest]); break }
    case 'CurrentDirectory': config.currentDirectory = value; break
    case 'PrefilledFile': config.prefilled.push(pair(value, ':', name)); break
    case 'ExpectedFile': config.expectedFiles.push(pair(value, ':', name)); break
    case 'Stdin': config.stdin = value; break
    case 'StdinFile': config.stdin = readFileSync(join(folder, value)); break
    case 'ProgramName': config.programName = value; break
    case 'DefaultMappedDirectories': config.defaultMappedDirectories = value === 'true'; break
    case 'FileSystems': config.fileSystems = value; break
    // These narrow where a test runs to hosts and libraries this is not.
    case 'UnixOnly': case 'IgnoreMacOS': case 'MinimalLibc': break
    case 'Toolchains': state.toolchains = value.split(',').map(s => s.trim().toLowerCase()).filter(s => s !== ''); break
    default: throw new Error(`unknown directive ${name}`)
  }
}
