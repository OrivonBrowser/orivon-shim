// The shell engine (just-bash, bundled by scripts/build-shell-engine.ts), loaded on the first command that needs it.

export type { CommandContext, ShellResult } from './engine.generated.mjs'
export type Engine = typeof import('./engine.generated.mjs')

let loading: Promise<Engine> | undefined

export async function loadEngine (): Promise<Engine> {
  loading ??= import('./engine.generated.mjs')
  return await loading
}
