// `_http_common` and `_connectionListener` in a page's bundle, plain and minified: the names are Node's, and a parser
// of the bundled module reads a message.

import esbuild from 'esbuild'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const RESULT = '__orivonHttpParserUnderTest'

const entry = [
  "const { HTTPParser, parsers, freeParser, methods } = require('_http_common')",
  "const { _connectionListener, Server } = require('http')",
  'const parser = new HTTPParser()',
  'parser.initialize(HTTPParser.REQUEST, {})',
  'const seen = []',
  'parser[HTTPParser.kOnHeadersComplete] = (major, minor, headers, method, url) => { seen.push(methods[method], url) }',
  "parser.execute(Buffer.from('PUT /y HTTP/1.1\\r\\n\\r\\n'))",
  `globalThis.${RESULT} = {`,
  '  names: [HTTPParser.name, freeParser.name, parsers.name, parsers.constructor.name, _connectionListener.name],',
  '  listens: new Server().listeners("connection")[0] === _connectionListener,',
  '  seen',
  '}'
].join('\n')

describe.each([false, true])('the HTTP internals in a page bundle, minified %s', (minify) => {
  it('keep Node\'s names and parse', async () => {
    const built = await esbuild.build({
      stdin: { contents: entry, resolveDir: REPO_ROOT, sourcefile: 'entry.js', loader: 'js' },
      bundle: true,
      platform: 'browser',
      format: 'iife',
      minify,
      write: false,
      plugins: [orivonShimPlugin()],
      logLevel: 'silent'
    })
    // eslint-disable-next-line no-new-func -- runs the bundle the way a <script> tag would.
    new Function(built.outputFiles[0]!.text)()
    expect((globalThis as unknown as Record<string, unknown>)[RESULT]).toEqual({
      names: ['HTTPParser', 'freeParser', 'parsers', 'FreeList', 'connectionListener'],
      listens: true,
      seen: ['PUT', '/y']
    })
  }, 120_000)
})
