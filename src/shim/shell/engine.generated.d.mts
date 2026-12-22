// The types of what engine.generated.mjs exports that the shell uses: a slice of just-bash's and modern-tar's own.

export interface ShellNode { type: string, [key: string]: any }

export interface ShellResult {
  stdout: string
  stderr: string
  exitCode: number
  stdoutKind?: 'text' | 'bytes'
  stdoutEncoding?: 'binary'
}

export interface CommandContext {
  fs: unknown
  cwd: string
  env: Map<string, string>
  exportedEnv?: Record<string, string>
  /** One character per byte. */
  stdin: string
  stdinProvided?: boolean
  signal?: AbortSignal
}

export interface ShellCommand {
  name: string
  trusted?: boolean
  execute: (args: string[], context: CommandContext) => Promise<ShellResult>
}

export class Bash {
  constructor (options?: Record<string, unknown>)
  commands: Map<string, ShellCommand>
  exec (script: string, options?: Record<string, unknown>): Promise<ShellResult>
  transform (script: string): unknown
  registerTransformPlugin (plugin: { name: string, transform: (context: { ast: ShellNode }) => { ast: ShellNode } }): void
}

export interface TarHeader { name: string, size: number, type?: string, mode?: number, mtime?: Date, linkname?: string }
export interface TarEntry { header: TarHeader, data?: Uint8Array }
export function packTar (entries: readonly TarEntry[]): Promise<Uint8Array>
export function unpackTar (archive: Uint8Array): Promise<TarEntry[]>
export function getCommandNames (): string[]
