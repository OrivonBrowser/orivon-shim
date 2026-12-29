// The background jobs of one shell, and `kill`, `jobs`, `wait` and `trap` over them. A job is a shell of its own,
// running beside the line that started it; its process id is made up, as there is no process.

import type { ShellResult } from './engine.js'
import type { Left } from './pipe.js'

export const SIGNALS: Readonly<Record<string, number>> = { HUP: 1, INT: 2, QUIT: 3, ABRT: 6, KILL: 9, USR1: 10, USR2: 12, PIPE: 13, ALRM: 14, TERM: 15 }

/** What the shell says of a job it waited for that a signal ended. */
const ENDED: Readonly<Record<number, string>> = { 1: 'Hangup\n', 9: 'Killed\n', 15: 'Terminated\n' }

/** `$$`. */
export const SHELL_PID = 1

const ok = (stdout = '', exitCode = 0): ShellResult => ({ stdout, stderr: '', exitCode })
const fail = (stderr: string, exitCode: number): ShellResult => ({ stdout: '', stderr, exitCode })

/** The signal `name` spells (`TERM`, `SIGTERM`, `15`, `0`, `EXIT`), without its `SIG`. */
export function signalName (name: string): string | undefined {
  if (name === '0' || name === 'EXIT') return 'EXIT'
  const found = /^\d+$/.test(name) ? Object.keys(SIGNALS).find((key) => SIGNALS[key] === Number(name)) : name.toUpperCase().replace(/^SIG/, '')
  return found !== undefined && Object.hasOwn(SIGNALS, found) ? found : undefined
}

export interface Running {
  readonly id: number
  readonly pid: number
  readonly holds: boolean
  status: number | undefined
  readonly done: Promise<number>
  kill: (signal: string) => void
  /** What ends the shell ends this job no more. */
  part: () => void
}

export class Jobs {
  readonly #all: Running[] = []
  #pid = 1000

  /** Starts `run`, which is stopped when the signal it is handed aborts, with the signal's name as the reason. */
  start (holds: boolean, outer: AbortSignal, run: (signal: AbortSignal) => Promise<number>): Running {
    const controller = new AbortController()
    const forward = (): void => { controller.abort(outer.reason) }
    outer.addEventListener('abort', forward, { once: true })
    const killed = new Promise<number>((done) => {
      controller.signal.addEventListener('abort', () => { done(128 + (SIGNALS[String(controller.signal.reason).replace(/^SIG/, '')] ?? 15)) }, { once: true })
    })
    const job: Running = {
      id: this.#all.reduce((most, other) => Math.max(most, other.id), 0) + 1,
      pid: ++this.#pid,
      holds,
      status: undefined,
      done: Promise.race([run(controller.signal).catch(() => 2), killed]).then((status) => {
        outer.removeEventListener('abort', forward)
        job.status = controller.signal.aborted ? 128 + (SIGNALS[String(controller.signal.reason).replace(/^SIG/, '')] ?? 15) : status
        return job.status
      }),
      kill: (signal) => { controller.abort(`SIG${signal}`) },
      part: () => { outer.removeEventListener('abort', forward) }
    }
    this.#all.push(job)
    return job
  }

  /** `%1`, `%%`, `%-` or a process id. */
  find (spec: string): Running | undefined {
    if (spec === '%%' || spec === '%+' || spec === '%') return this.#all.at(-1)
    if (spec === '%-') return this.#all.at(-2)
    return spec.startsWith('%') ? this.#all.find((job) => job.id === Number(spec.slice(1))) : this.#all.find((job) => job.pid === Number(spec))
  }

  /** Hands over every job that runs still. */
  leave (to: (left: Left) => void): void {
    for (const job of this.#all) {
      if (job.status !== undefined) continue
      // The engine ends what a command of a line started by aborting it, once that command is through.
      job.part()
      to({ holds: job.holds, done: job.done, kill: (signal) => { job.kill(signal.replace(/^SIG/, '')) } })
    }
  }

  /** Every job whose output is the caller's has ended. */
  async drain (): Promise<void> {
    for (let at = 0; at < this.#all.length; at++) if (this.#all[at]?.holds === true) await this.#all[at]?.done
  }

  list (): ShellResult {
    const lines = this.#all.map((job, index) => {
      const mark = index === this.#all.length - 1 ? '+' : index === this.#all.length - 2 ? '-' : ' '
      const state = job.status === undefined ? 'Running' : job.status === 0 ? 'Done' : `Done(${String(job.status)})`
      return `[${String(job.id)}] ${mark} ${state.padEnd(27)}\n`
    })
    this.#forget((job) => job.status !== undefined)
    return ok(lines.join(''))
  }

  async wait (specs: string[], shell: string, line: number): Promise<ShellResult> {
    if (specs.length === 0) {
      await Promise.all(this.#all.map((job) => job.done))
      return ok()
    }
    let status = 0
    let errors = ''
    for (const spec of specs) {
      const job = this.find(spec)
      if (job !== undefined) {
        status = await job.done
        errors += ENDED[status - 128] ?? ''
        this.#forget((other) => other === job)
      } else if (spec.startsWith('%')) {
        errors += `${shell}: ${String(line)}: wait: No such job: ${spec}\n`
        status = 2
      } else status = 127
    }
    return { stdout: '', stderr: errors, exitCode: status }
  }

  /** `kill`, with `self` for a signal sent to the shell itself. */
  async kill (args: string[], shell: string, line: number, self: (signal: string) => Promise<ShellResult>): Promise<ShellResult> {
    const rest = [...args]
    let signal: string | undefined = 'TERM'
    let spelled = ''
    if (rest[0] === '-s') { rest.shift(); spelled = rest.shift() ?? ''; signal = spelled === '0' ? 'EXIT' : signalName(spelled) } else if (rest[0] === '--') rest.shift()
    else if (rest[0]?.startsWith('-') === true) { spelled = (rest.shift() as string).slice(1); signal = signalName(spelled) }
    const say = (text: string): string => `${shell}: ${String(line)}: kill: ${text}\n`
    if (signal === undefined) return fail(say(`invalid signal number or name: ${spelled}`), 2)
    if (rest.length === 0) return fail('Usage: kill [-s sigspec | -signum | -sigspec] [pid | job]... or\nkill -l [exitstatus]\n', 2)
    const result = ok()
    for (const spec of rest) {
      if (Number(spec) === SHELL_PID && !spec.startsWith('%')) {
        if (signal !== 'EXIT') {
          const own = await self(signal)
          result.stdout += own.stdout
          result.stderr += own.stderr
        }
        continue
      }
      const job = this.find(spec)
      if (job === undefined || job.status !== undefined) {
        // dash ends this one with an empty line.
        result.stderr += job === undefined && spec.startsWith('%') ? say(`No such job: ${spec}`) : `${say('No such process')}${shell.endsWith('bash') ? '' : '\n'}`
        result.exitCode = 1
      } else if (signal !== 'EXIT') job.kill(signal)
    }
    return result
  }

  #forget (which: (job: Running) => boolean): void {
    for (let at = this.#all.length - 1; at >= 0; at--) if (which(this.#all[at] as Running)) this.#all.splice(at, 1)
  }
}

/** `trap`: what each signal, and the shell's end, runs. */
export function trap (traps: Map<string, string>, args: string[], shell: string, line: number): ShellResult {
  const rest = args[0] === '--' ? args.slice(1) : [...args]
  if (rest.length === 0 || rest[0] === '-p') {
    return ok([...traps].map(([signal, action]) => `trap -- '${action.replace(/'/g, "'\\''")}' ${signal}\n`).join(''))
  }
  // `trap INT` alone, or a number first, resets.
  const reset = rest.length === 1 || /^\d+$/.test(rest[0] as string)
  const action = reset ? '-' : rest.shift() as string
  for (const given of rest) {
    const signal = signalName(given)
    if (signal === undefined) return fail(`trap: ${given}: bad trap\n`, 1)
    if (action === '-') traps.delete(signal)
    else traps.set(signal, action)
  }
  return ok()
}
