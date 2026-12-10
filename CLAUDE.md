# orivon-shim: agent operating instructions

This is the source of truth of `@orivon/shim` (MIT, public): Node's builtins rebuilt on `orivon.*`
(`src/shim/`), the `electron` compatibility package (`src/shim-electron/`), a hash-checked copy of
Orivon's `src/contracts/`, and the tables of what works (`docs/compatibility/`). Orivon, the browser,
pins a version of this package. `README.md` is the map for a developer using it; each folder under
`src/` has a `README.md` saying what is in it, what it may depend on and what it must never import:
read it before editing there.

## Rules

1. **Public repository: never name a private thing.** No private repository, unreleased work, partner
   or name held under an agreement, in a file, a commit message or any text that leaves this machine.
2. **Never hand-edit `src/contracts/` or `SOURCE.json`.** Change the types in Orivon, then run
   `node scripts/sync-contracts.mjs <Orivon checkout>`. `check:contracts-copy` fails on any
   difference.
3. **No native modules in the dependencies.** They break `npm install` on Windows and macOS.
   JavaScript and WebAssembly pass (`check:natives`).
4. **A generated file is rewritten only through its switch** (`ORIVON_WRITE_*`, listed in
   `README.md`), and a stale one is a finding: say what changed, rewrite it, read the diff. Never edit
   one by hand, and never loosen the test that found it stale.
5. **Docs say how things work now.** Markdown, `kebab-case.md`, ASCII prose. Never who decided or how
   it got there: history stays in git. Say which scope a limit bounds (this build, this repository,
   the project); mark an unconfirmed call *provisional* and say what would settle it. Do not
   over-document. A relative link stays inside this repository, and a page of Orivon is its
   `https://github.com/OrivonBrowser/orivon-mvp/blob/main/<path>` URL (`check:links`).
6. **A check is never weakened to pass.** Fix the cause, or say plainly why the check is wrong.

## Commands

| Command | When |
|---|---|
| `npm run typecheck` | After any `.ts` or `.mjs` change |
| `npx vitest run <folder>` | The tests of what you changed, by folder (`src/shim/net`, `scripts`); the whole suite is CI's. A change in `src/shim/bundler/` also runs `src/shim/worker`: the Worker runtime is built with the plugin, and its freshness test is there |
| `npm run check:natives`, `check:page-globals`, `check:contracts-copy`, `check:links` | The guards; CI runs each |
| `npm pack --dry-run` | What ships: sources, `dist/` (the compiled modules, built at pack by `npm run build:dist`) and docs, no tests, no `scripts/` or `examples/` |
| `npm run smoke:pack` | Packs, installs into a scratch project and bundles `examples/node-server`; needs the network |
| `node scripts/sync-contracts.mjs <Orivon checkout>` | Refreshes the contracts copy from Orivon |

## How a change is proven

- **Here:** a unit test in the folder's `tests/`. They run against the page's polyfills, not Node's
  builtins (`vitest.config.ts`), as a bundled app gets them.
- **In Orivon:** what an app relies on is a row of its app-behaviour catalogue, proven by an
  end-to-end spec that runs the browser against `@orivon/shim`. `orivon-e2e.yml` runs the specs
  Orivon selects for a new version of this package against each pull request here, so a change that
  breaks an app fails before it merges. A new behaviour is done when the Orivon pull request that
  bumps the pin, with its row and spec, passes.
- **CI here** runs the typecheck, the tests and the guards on Linux, Windows and macOS with Node 24 (the
  tests need its JSPI), and `smoke:pack` on Linux and Windows with Node 22. Only Linux runs locally: a path
  or line-ending assumption shows up on the other two (guest paths are POSIX, so a shim module imports
  `path/posix`; text is LF).
