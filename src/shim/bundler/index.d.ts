// Generated from esbuild-plugin.ts, which holds the comments, by tests/plugin-js.test.ts (ORIVON_WRITE_PLUGIN_JS=1). Do not edit.
import type { Plugin } from 'esbuild';
/** The directory every Node-shaped path in an app agrees on (virtual-root.ts). */
export declare const virtualRoot: string;
/** Files a port copies next to its bundle: the engine fetches `sqlite3.wasm` relative to the module that holds its code. */
export declare function shimAssets(): readonly {
    readonly name: string;
    readonly path: string;
}[];
type BrowserEntries = readonly (readonly [string, string | false])[];
export interface PackageInfo {
    readonly dir: string;
    readonly main: string;
    readonly browser: BrowserEntries;
}
/**
 * The package a file belongs to: its nearest package.json that names a package. A nested
 * package.json that only sets `type` (uuid's `dist/cjs/`) is part of the package above it.
 * Exported for the plugin's own tests.
 */
export declare function packageOf(file: string): PackageInfo | undefined;
/** What a package's `browser` field says about `wanted`: another file, `false` for empty, or undefined. Exported for the plugin's own tests. */
export declare function browserRule(info: PackageInfo, wanted: string): string | false | undefined;
export declare function orivonShimPlugin(): Plugin;
export {};
