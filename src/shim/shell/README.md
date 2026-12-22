# `src/shim/shell/`: the shell behind `child_process`

**What lives here.** The POSIX shell `exec`, `options.shell`, `sh -c` and the utilities (`ls`, `grep`, `sed` and the rest) run on.
The interpreter and the utilities are [`just-bash`](https://github.com/vercel-labs/just-bash), bundled with `modern-tar` by
[`../../../scripts/build-shell-engine.ts`](../../../scripts/build-shell-engine.ts) into `engine.generated.mjs`
(licences in `LICENSES.engine.txt`), and loaded on the first command that needs it. It runs in the realm that started the
command, over the app's own files (`files.ts`, on `fs/promises`); no operating-system process exists.

`run.ts`, the entry, is `shellWorker(request, startProgram)`: the worker of a `ChildProcess`, so `kill()`, `timeout`, `signal`,
`maxBuffer` and the `stdio` modes are the child's own. `../child-process/shell.ts` decides which `spawn` goes there.
`session.ts` runs one line, `script.ts` reads it first, `tools.ts` adds `uname` and `tar`, `messages.ts` words the shell's errors.

**Depends on** `../fs/`, `../polyfills/` (`os`, `zlib`) and types of `../child-process/` and `../worker/`. **Never imports** `electron`.

## Design notes

**A name in a command line** is a shell builtin, a utility, `node`, or else a program of the app (`spawnProgram`, the same
lookup as `spawn`), and otherwise `/bin/sh: 1: name: not found` with status 127. Spawned by name, a program the app ships
wins over the utility of the same name.

**Output is written as it comes, where the order allows** (`script.ts`). The engine answers a command's output when the whole
line has ended, so each command whose output is the shell's own is rewritten to write at once. A line with a function
definition, `eval`, `source`, a printing builtin (`export -p`, `type`, `command -v`, `set`) or a command named by a variable keeps
all of its output to the end, so nothing is ever out of order. A pipeline passes a stage's whole output to the next one:
`tail -f x | grep y` shows nothing until it ends.

**Standard input is taken whole** where a utility of the line reads it, since the engine reads it as one string; a program of
the app that the line runs takes it as it arrives.

**The words are `sh`'s** for `/bin/sh` (dash's, as on Linux) and bash's for `bash`. A utility's own messages are the engine's,
which differ from GNU's in places, and a failed `cd` or `<` answers status 1 where dash answers 2.
