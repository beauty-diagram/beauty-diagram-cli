#!/usr/bin/env node
// Invoked by the npm `postversion` lifecycle script.
//
// The plugin repos push here (`git push --follow-tags origin main`). This one
// deliberately does NOT: publishing to npm is the maintainer's step, done with
// their own auth and usually after eyeballing the build. `npm version` has
// already made the commit and the tag; this just prints what is left so the
// handoff doesn't rely on memory.

import { readFileSync } from 'node:fs'

const { version, name } = JSON.parse(readFileSync('package.json', 'utf8'))
const tag = `v${version}`

console.log(`
  ${name} ${version} is committed and tagged as ${tag} — not pushed.

  Remaining steps (yours):

    git push origin main
    git push origin ${tag}
    npm publish --access public

  Pushing the tag triggers .github/workflows/release.yml, which turns the
  CHANGELOG's "## [${version}]" section into the GitHub Release notes.
  npm publish runs prepublishOnly, so the published tarball is a fresh build.
`)
