// What the plugin's `workerRuntime: 'file'` answers launch-file.ts with: each script's address from the bundle's own folder.
declare module 'orivon-shim-worker-files' {
  export const RUNTIME_FILE: string
  export const WASIX_RUNTIME_FILE: string
  export const WASIX_WINDOW_RUNTIME_FILE: string
}
