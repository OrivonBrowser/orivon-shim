// What `process.loadEnvFile` reads with: the synchronous `fs` and `util.parseEnv`, each of which registers itself for
// `process` as it loads (globals.ts). The plugin adds this to a bundle whose own code names `loadEnvFile`.
import './fs.js'
import '../polyfills/util.js'
