// Run under Node by support-claims-module.test.ts, in a folder of its own: `Module._preloadModules` of each request on its
// own, printed as JSON (`loaded`, or the error's class name and code). `process.argv[2]` is the requests, as a JSON array.

const out = {}
for (const request of JSON.parse(process.argv[2])) {
  try {
    require('node:module')._preloadModules([request])
    out[request] = 'loaded'
  } catch (error) {
    out[request] = { name: error.constructor.name, code: error.code }
  }
}
process.stdout.write(JSON.stringify(out))
