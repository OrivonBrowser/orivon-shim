// The package under Vite 8 (support/dist-bundlers.ts), in a build and served in development.

import { describeDevServer, describeOnlyAliases, setUpProject } from './support/dist-bundlers.js'

setUpProject()
describeOnlyAliases('vite 8')
describeDevServer('vite 8', 'vite-8')
