// Node's `internal/util/colors` and the colour-depth rules of `internal/tty`: whether a stream is coloured, from
// `FORCE_COLOR`, `NO_COLOR`, `NODE_DISABLE_COLORS`, `TERM` and the CI variables, and the escape codes the reporters
// print. A page has no terminal, so a stream is coloured only when `FORCE_COLOR` says so or the stream reports
// itself a TTY.

import { release } from 'os'

const COLORS_2 = 1
const COLORS_16 = 4
const COLORS_256 = 8
const COLORS_16m = 24

const TERM_ENVS: Record<string, number> = {
  eterm: COLORS_16,
  cons25: COLORS_16,
  console: COLORS_16,
  cygwin: COLORS_16,
  dtterm: COLORS_16,
  gnome: COLORS_16,
  hurd: COLORS_16,
  jfbterm: COLORS_16,
  konsole: COLORS_16,
  kterm: COLORS_16,
  mlterm: COLORS_16,
  mosh: COLORS_16m,
  putty: COLORS_16,
  st: COLORS_16,
  'rxvt-unicode-24bit': COLORS_16m,
  terminator: COLORS_16m,
  'xterm-kitty': COLORS_16m
}

const CI_ENVS: ReadonlyArray<readonly [string, number]> = [
  ['APPVEYOR', COLORS_256],
  ['BUILDKITE', COLORS_256],
  ['CIRCLECI', COLORS_16m],
  ['DRONE', COLORS_256],
  ['GITEA_ACTIONS', COLORS_16m],
  ['GITHUB_ACTIONS', COLORS_16m],
  ['GITLAB_CI', COLORS_256],
  ['TRAVIS', COLORS_256]
]

const TERM_ENVS_REG_EXP = [/ansi/, /color/, /linux/, /direct/, /^con[0-9]*x[0-9]/, /^rxvt/, /^screen/, /^xterm/, /^vt100/, /^vt220/]

type Env = Record<string, string | undefined>

const has = (env: Env, key: string): boolean => Object.prototype.hasOwnProperty.call(env, key)

/** The environment of the page's `process`. It is read through a local: a bundler's define of `globalThis.process.env` would match one optional chain from `globalThis` and drop its `?.` (util-debuglog.ts). */
function processEnv (): Env {
  const current = globalThis.process as { env?: Env } | undefined
  return current?.env ?? {}
}

/** The number of colours a terminal with this environment shows: 1 (none), 4, 8 or 24 bits, as Node's `getColorDepth`. */
export function getColorDepth (env: Env = processEnv()): number {
  if (env.FORCE_COLOR !== undefined) {
    switch (env.FORCE_COLOR) {
      case '':
      case '1':
      case 'true':
        return COLORS_16
      case '2':
        return COLORS_256
      case '3':
        return COLORS_16m
      default:
        return COLORS_2
    }
  }

  if ((env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== '') ||
      (env.NO_COLOR !== undefined && env.NO_COLOR !== '') ||
      env.TERM === 'dumb') {
    return COLORS_2
  }

  if (globalThis.process?.platform === 'win32') {
    const parts = release().split('.', 3)
    if (Number(parts[0]) >= 10) {
      const build = Number(parts[2])
      if (build >= 14931) return COLORS_16m
      if (build >= 10586) return COLORS_256
    }
    return COLORS_16
  }

  if (env.TMUX) return COLORS_16m
  if (has(env, 'TF_BUILD') && has(env, 'AGENT_NAME')) return COLORS_16

  if (has(env, 'CI')) {
    for (const [name, depth] of CI_ENVS) if (has(env, name)) return depth
    if (env.CI_NAME === 'codeship') return COLORS_256
    return COLORS_2
  }

  if ('TEAMCITY_VERSION' in env) {
    return /^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/.exec(env.TEAMCITY_VERSION ?? '') !== null ? COLORS_16 : COLORS_2
  }

  switch (env.TERM_PROGRAM) {
    case 'iTerm.app':
      if (!env.TERM_PROGRAM_VERSION || /^[0-2]\./.exec(env.TERM_PROGRAM_VERSION) !== null) return COLORS_256
      return COLORS_16m
    case 'HyperTerm':
    case 'MacTerm':
      return COLORS_16m
    case 'Apple_Terminal':
      return COLORS_256
  }

  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return COLORS_16m

  if (env.TERM) {
    if (/^xterm-256/.exec(env.TERM) !== null) return COLORS_256
    const termEnv = env.TERM.toLowerCase()
    if (TERM_ENVS[termEnv] !== undefined) return TERM_ENVS[termEnv] as number
    if (TERM_ENVS_REG_EXP.some((term) => term.exec(termEnv) !== null)) return COLORS_16
  }
  if (env.COLORTERM) return COLORS_16
  return COLORS_2
}

export interface ColorStream { isTTY?: boolean, getColorDepth?: () => number }

export interface Colors {
  blue: string
  green: string
  white: string
  yellow: string
  red: string
  gray: string
  clear: string
  reset: string
  hasColors: boolean
  shouldColorize: (stream: ColorStream | undefined) => boolean
  refresh: () => void
}

/** Whether output to `stream` is coloured: `FORCE_COLOR` decides when it is set, else a TTY that shows more than two colours. */
function shouldColorize (stream: ColorStream | undefined): boolean {
  if (processEnv().FORCE_COLOR !== undefined) return getColorDepth() > 2
  return stream?.isTTY === true && (typeof stream.getColorDepth === 'function' ? stream.getColorDepth() > 2 : true)
}

/** The escape codes the reporters print, as `internal/util/colors` holds them: empty strings until `refresh()` finds colour wanted. */
export const colors: Colors = {
  blue: '',
  green: '',
  white: '',
  yellow: '',
  red: '',
  gray: '',
  clear: '',
  reset: '',
  hasColors: false,
  shouldColorize,
  refresh () {
    const on = shouldColorize(globalThis.process?.stderr as ColorStream | undefined)
    colors.blue = on ? '\u001b[34m' : ''
    colors.green = on ? '\u001b[32m' : ''
    colors.white = on ? '\u001b[39m' : ''
    colors.yellow = on ? '\u001b[33m' : ''
    colors.red = on ? '\u001b[31m' : ''
    colors.gray = on ? '\u001b[90m' : ''
    colors.clear = on ? '\u001bc' : ''
    colors.reset = on ? '\u001b[0m' : ''
    colors.hasColors = on
  }
}

colors.refresh()
