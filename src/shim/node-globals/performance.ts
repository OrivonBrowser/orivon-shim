// `performance.timerify`, `eventLoopUtilization`, `nodeTiming` and `markResourceTiming` are defined when `perf_hooks`
// loads, so a bundle that names one of them through the global loads it (bundler/named-features.ts).
import '../polyfills/perf-hooks.js'
