// The shell's own messages. `/bin/sh` on Linux is dash, whose words programs read (`command-exists`, `shelljs`), and
// the engine speaks bash's: asked for `sh`, its messages are rewritten to dash's. The utilities' words are theirs.

export function notFound (shell: 'sh' | 'bash', name: string, line: number, spelled: string): string {
  return shell === 'sh' ? `${spelled}: ${String(line)}: ${name}: not found\n` : `${spelled}: line ${String(line)}: ${name}: command not found\n`
}

type Words = (...found: string[]) => string

const SYNTAX: ReadonlyArray<readonly [RegExp, Words]> = [
  [/unexpected EOF while looking for matching `["'`]'/, () => 'Syntax error: Unterminated quoted string'],
  [/syntax error: unexpected end of file.*/, () => 'Syntax error: end of file unexpected'],
  [/syntax error near unexpected token `([^']*)'.*/, (_all, token) => `Syntax error: "${token ?? ''}" unexpected`],
  [/Expected RPAREN, got EOF.*/, () => 'Syntax error: end of file unexpected (expecting ")")'],
  [/Expected (\w+), got EOF.*/, (_all, word) => `Syntax error: end of file unexpected (expecting "${(word ?? '').toLowerCase()}")`],
  [/syntax error.*/i, () => 'Syntax error']
]

export function shellWords (shell: 'sh' | 'bash', spelled: string, stderr: string): string {
  if (!stderr.includes('bash: ')) return stderr
  if (shell === 'bash') return spelled === 'bash' ? stderr : stderr.replace(/^bash: /gm, `${spelled}: `)
  return stderr.replace(/^bash: (?:line (\d+): )?(.*)$/gm, (_all, line: string | undefined, rest: string) => {
    const parse = /^syntax error: Parse error at (\d+):\d+: (.*)$/.exec(rest)
    let text = parse?.[2] ?? rest
    for (const [pattern, words] of SYNTAX) {
      if (pattern.test(text)) { text = text.replace(pattern, words); break }
    }
    text = text
      .replace(/^cd: (.*): (No such file or directory|Not a directory)$/, "cd: can't cd to $1")
      .replace(/^(.*): command not found$/, '$1: not found')
      .replace(/^(?!cd: )([^:]+): No such file or directory$/, 'cannot open $1: No such file')
    return `${spelled}: ${parse?.[1] ?? line ?? '1'}: ${text}`
  })
}
