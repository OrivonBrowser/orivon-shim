// `console.Console` is set when the `console` module loads, so a bundle that names it through the global loads it
// (bundler/named-features.ts).
import '../polyfills/console.js'
