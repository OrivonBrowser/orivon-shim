// Small pieces of scaffolding the scripts of this repository share.

import { execFileSync } from 'node:child_process'
import { relative, sep } from 'node:path'

/**
 * True when this module was the process's entry point (`node script.mjs`), false
 * when it was only imported, by its own test or by another script. It guards the
 * side-effecting block every script ends with, so importing one for its exported
 * function does not also run its reporting and exit code.
 */
export function isInvokedDirectly (moduleUrl) {
  return process.argv[1] !== undefined &&
    moduleUrl === new URL(`file://${process.argv[1]}`).href
}

/**
 * A path relative to `root`, with forward slashes on every platform, so a report
 * naming a backslash path is not the one place a guard's output stops being the
 * same everywhere.
 */
export function relativeToRoot (root, full) {
  return relative(root, full).split(sep).join('/')
}

/**
 * Every path git tracks under `root`, forward-slashed and root-relative.
 *
 * Tracked files are the right scope for a guard whose subject is what reaches
 * GitHub or a reviewer: untracked scratch files and ignored build output cannot,
 * and scanning them produces false alarms that get the guard switched off.
 *
 * THROWS when `root` is not a git working tree, or `git` itself fails: a guard
 * that scans nothing must fail loudly, not pass.
 */
export function trackedFiles (root) {
  // stderr is piped, not inherited: a failing git then lands in the thrown
  // error's message instead of the console of an otherwise-quiet run.
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return out.split('\0').filter(Boolean)
}
