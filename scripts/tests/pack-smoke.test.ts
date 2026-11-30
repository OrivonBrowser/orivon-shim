// Only the smoke's own judgement is tested here: it installs from the npm registry, so the run itself is
// `npm run smoke:pack`. A check that finds nothing in a bundle that has something is the failure to prevent.
import { describe, expect, it } from 'vitest'
import { unresolvedBuiltins } from '../pack-smoke.mjs'

describe('unresolvedBuiltins', () => {
  it('finds a static import, with or without the node: prefix, and a side-effect import', () => {
    const code = 'import fs from "node:fs";\nimport { join } from "path";\nimport "net";\nexport { x } from \'node:http\';\n'
    expect(unresolvedBuiltins(code)).toEqual(['net', 'node:fs', 'node:http', 'path'])
  })

  it('finds a require and a dynamic import call, as esbuild writes an external one', () => {
    const code = 'var a = __require("child_process");\nvar b = require(\'zlib\');\nconst c = await import("node:os");\n'
    expect(unresolvedBuiltins(code)).toEqual(['child_process', 'node:os', 'zlib'])
  })

  it('leaves alone a package, a relative path, a method named require and a builtin named in a string', () => {
    const code = [
      'import { a } from "buffer/";',
      'import b from "./local.js";',
      'import c from "events/";',
      'loader.require("fs");',
      'var message = "use node:fs for this";'
    ].join('\n')
    expect(unresolvedBuiltins(code)).toEqual([])
  })

  it('finds nothing in a bundle with no import at all', () => {
    expect(unresolvedBuiltins('var x = 1;\nconsole.log(x)\n')).toEqual([])
  })
})
