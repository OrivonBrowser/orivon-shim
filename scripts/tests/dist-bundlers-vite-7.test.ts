// The package under Vite 7 (support/dist-bundlers.ts), in a build and served in development.

import { describeDevServer, describeOnlyAliases, setUpProject } from './support/dist-bundlers.js'

setUpProject()
describeOnlyAliases('vite 7')
describeDevServer('vite 7', 'vite')
