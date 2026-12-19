// The flags a worker_threads Worker accepts in `execArgv`: the Node option parser's names, minus the ones a thread cannot
// take (V8's own flags, `--title`, `--version`, `--help`). Recorded from Node 24.11.1; `tests/worker-exec-argv.test.ts`
// holds every name to that Node's own `Worker` where the Node that runs it is the same one.

import { codedError } from '../node-errors.js'

/** Flags that take no value; `--flag=value` is accepted as well and the value is not read. */
export const BOOLEAN_FLAGS: readonly string[] = (
    'addons allow-addons allow-child-process allow-wasi allow-worker async-context-frame build-snapshot ' +
    'check cpu-prof deprecation disable-sigusr1 enable-network-family-autoselection enable-source-maps ' +
    'entry-url es-module-specifier-resolution experimental-abortcontroller experimental-addon-modules ' +
    'experimental-default-config-file experimental-detect-module experimental-eventsource ' +
    'experimental-fetch experimental-global-customevent experimental-global-navigator ' +
    'experimental-global-webcrypto experimental-import-meta-resolve ' +
    'experimental-inspector-network-resource experimental-json-modules experimental-modules ' +
    'experimental-network-inspection experimental-print-required-tla experimental-quic ' +
    'experimental-repl-await experimental-report experimental-require-module ' +
    'experimental-specifier-resolution experimental-sqlite experimental-strip-types ' +
    'experimental-test-coverage experimental-test-module-mocks experimental-top-level-await ' +
    'experimental-transform-types experimental-vm-modules experimental-wasi-unstable-preview1 ' +
    'experimental-wasm-modules experimental-websocket experimental-webstorage experimental-worker ' +
    'experimental-worker-inspection extra-info-on-fatal-exception force-async-hooks-checks ' +
    'force-context-aware force-node-api-uncaught-exceptions-policy frozen-intrinsics global-search-paths ' +
    'heap-prof http-parser insecure-http-parser inspect inspect-brk inspect-wait interactive napi-modules ' +
    'network-family-autoselection pending-deprecation permission preserve-symlinks preserve-symlinks-main ' +
    'print prof-process report-exclude-env report-exclude-network report-on-signal ' +
    'report-uncaught-exception test test-force-exit test-only test-update-snapshots throw-deprecation ' +
    'tls-max-v1.2 tls-max-v1.3 tls-min-v1.0 tls-min-v1.1 tls-min-v1.2 tls-min-v1.3 trace-deprecation ' +
    'trace-env trace-env-js-stack trace-env-native-stack trace-exit trace-promises trace-sync-io ' +
    'trace-tls trace-uncaught trace-warnings track-heap-objects use-env-proxy verify-base-objects ' +
    'warnings watch-preserve-output'
  ).split(' ')

/** The boolean flags `--no-<flag>` negates. */
export const NEGATABLE_FLAGS: readonly string[] = (
    'addons allow-addons allow-child-process allow-wasi allow-worker async-context-frame build-snapshot ' +
    'check cpu-prof deprecation disable-sigusr1 enable-network-family-autoselection enable-source-maps ' +
    'entry-url experimental-addon-modules experimental-default-config-file experimental-detect-module ' +
    'experimental-eventsource experimental-global-navigator experimental-import-meta-resolve ' +
    'experimental-inspector-network-resource experimental-network-inspection ' +
    'experimental-print-required-tla experimental-repl-await experimental-require-module ' +
    'experimental-shadow-realm experimental-sqlite experimental-strip-types experimental-test-coverage ' +
    'experimental-test-module-mocks experimental-transform-types experimental-vm-modules ' +
    'experimental-websocket experimental-webstorage experimental-worker-inspection ' +
    'extra-info-on-fatal-exception force-async-hooks-checks force-context-aware ' +
    'force-node-api-uncaught-exceptions-policy frozen-intrinsics global-search-paths heap-prof ' +
    'insecure-http-parser inspect inspect-brk inspect-wait interactive network-family-autoselection ' +
    'pending-deprecation permission preserve-symlinks preserve-symlinks-main print prof-process ' +
    'report-exclude-env report-exclude-network report-on-signal report-uncaught-exception test ' +
    'test-force-exit test-only test-update-snapshots throw-deprecation tls-max-v1.2 tls-max-v1.3 ' +
    'tls-min-v1.0 tls-min-v1.1 tls-min-v1.2 tls-min-v1.3 trace-deprecation trace-env trace-env-js-stack ' +
    'trace-env-native-stack trace-exit trace-promises trace-sync-io trace-tls trace-uncaught ' +
    'trace-warnings track-heap-objects use-env-proxy verify-base-objects warnings watch ' +
    'watch-preserve-output'
  ).split(' ')

/** Flags that need a value, written `--flag=value` or as the next argument. */
export const VALUE_FLAGS: readonly string[] = (
    'allow-fs-read allow-fs-write build-snapshot-config conditions cpu-prof-dir cpu-prof-interval ' +
    'cpu-prof-name debug-port diagnostic-dir disable-warning dns-result-order env-file env-file-if-exists ' +
    'eval experimental-config-file experimental-loader experimental-test-isolation heap-prof-dir ' +
    'heap-prof-interval heap-prof-name heapsnapshot-near-heap-limit heapsnapshot-signal import input-type ' +
    'inspect-port inspect-publish-uid loader localstorage-file max-http-header-size ' +
    'max-old-space-size-percentage network-family-autoselection-attempt-timeout redirect-warnings ' +
    'report-signal require test-concurrency test-coverage-branches test-coverage-exclude ' +
    'test-coverage-functions test-coverage-include test-coverage-lines test-global-setup test-isolation ' +
    'test-name-pattern test-reporter test-reporter-destination test-rerun-failures test-shard ' +
    'test-skip-pattern test-timeout tls-keylog trace-require-module unhandled-rejections watch ' +
    'watch-kill-signal watch-path'
  ).split(' ')

/** Single-dash flags: `-c`, `-i` and `-p` stand alone, `-C`, `-e` and `-r` take the next argument. */
export const SHORT_BOOLEAN_FLAGS: readonly string[] = ['-c', '-i', '-p']
export const SHORT_VALUE_FLAGS: readonly string[] = ['-C', '-e', '-r']

/** Flags Node hands to V8 that need an argument and then refuse it: a thread takes none of them. */
const V8_VALUE_FLAGS: ReadonlySet<string> = new Set(['stack-trace-limit'])
/** Flags Node answers with another name. */
const RENAMED_FLAGS: Readonly<Record<string, string>> = { 'experimental-shadow-realm': '--harmony-shadow-realm' }

/** Negating one of these takes no `=value`: `--no-inspect` is a flag and `--no-inspect=x` is not. */
const NEGATE_WITHOUT_VALUE: ReadonlySet<string> = new Set(['inspect', 'inspect-brk', 'inspect-wait'])

const booleanFlags = new Set(BOOLEAN_FLAGS)
const negatableFlags = new Set(NEGATABLE_FLAGS)
const valueFlags = new Set(VALUE_FLAGS)
const shortBoolean = new Set(SHORT_BOOLEAN_FLAGS)
const shortValue = new Set(SHORT_VALUE_FLAGS)

/**
 * What Node's option parser says is wrong with `execArgv`, as `new Worker` words it: a problem with the flags as given
 * (a missing argument, a bad negation) hides the flags that are merely unknown, and parsing ends at the first argument
 * that is not a flag, or at `--`. A flag's value is never read: Node's checks of one (`--input-type=bogus`) are not made.
 */
export function execArgvProblems (execArgv: readonly string[]): string[] {
  const unknown: string[] = []
  const problems: string[] = []
  const needsValue = (flag: string, index: number, hint = `${flag} requires an argument`): number => {
    const next = execArgv[index + 1] === undefined ? undefined : String(execArgv[index + 1])
    if (next !== undefined && !next.startsWith('-')) return index + 1
    problems.push(hint)
    return index
  }
  for (let index = 0; index < execArgv.length; index++) {
    const arg = String(execArgv[index])
    if (!arg.startsWith('-') || arg === '-' || arg === '--') break
    if (!arg.startsWith('--')) {
      if (shortValue.has(arg)) index = needsValue(arg, index)
      else if (!shortBoolean.has(arg)) unknown.push(arg)
      continue
    }
    const equals = arg.indexOf('=')
    const hasValue = equals !== -1
    const name = (hasValue ? arg.slice(2, equals) : arg.slice(2)).replaceAll('_', '-')
    if (name.startsWith('no-')) {
      const flag = name.slice(3)
      if (negatableFlags.has(flag)) {
        if (hasValue && NEGATE_WITHOUT_VALUE.has(flag)) problems.push(`${arg} is an invalid negation because it is not a boolean option`)
      } else if (booleanFlags.has(flag) || valueFlags.has(flag)) {
        problems.push(`${arg} is an invalid negation because it is not a boolean option`)
      } else {
        unknown.push(arg)
      }
    } else if (RENAMED_FLAGS[name] !== undefined) {
      unknown.push(RENAMED_FLAGS[name] as string)
    } else if (V8_VALUE_FLAGS.has(name)) {
      const next = hasValue ? index : needsValue(arg, index)
      if (hasValue || next !== index) unknown.push(arg)
      index = next
    } else if (booleanFlags.has(name)) {
      continue
    } else if (valueFlags.has(name)) {
      if (!hasValue) index = needsValue(arg, index, name === 'watch' ? '--watch requires specifying a file' : undefined)
    } else {
      unknown.push(arg)
    }
  }
  return problems.length > 0 ? problems : unknown
}

/** Throws what `new Worker(file, { execArgv })` throws for flags a thread cannot take. */
export function checkExecArgv (execArgv: readonly string[]): void {
  const problems = execArgvProblems(execArgv)
  if (problems.length > 0) throw codedError(Error, 'ERR_WORKER_INVALID_EXEC_ARGV', `Initiated Worker with invalid execArgv flags: ${problems.join(', ')}`)
}
