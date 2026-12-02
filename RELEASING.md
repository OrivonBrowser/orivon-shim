# Releasing `@orivon/shim`

A GitHub release publishes a version to npm. [`release.yml`](.github/workflows/release.yml) runs when a release is
published, and publishes with provenance through npm's trusted publishing: the job proves to npm which repository and
workflow it is with an OIDC token, so no npm token is stored in this repository or in GitHub.

## A new version

1. Set the version: `npm version <x.y.z> --no-git-tag-version` rewrites `version` in `package.json` and
   `npm-shrinkwrap.json` together. Commit it and merge it to `main` once CI is green.
2. On GitHub, create a release for the tag `v<x.y.z>` (create the tag on publish, target `main`) and publish it.
3. `release.yml` then:
   - fails unless the tag is `v` followed by the `version` in `package.json`;
   - runs `ci.yml`: the typecheck, the tests and the guards on Linux, Windows and macOS, and the pack smoke;
   - publishes with `--provenance --access public`, on npm 11.5.1 or later and Node 22.14 or later, which trusted
     publishing needs.

A prerelease version (`1.2.0-rc.1`) is published under the `next` dist-tag, so `npm install @orivon/shim` never gets it.
npm refuses a version it already holds: a release that failed after npm accepted the version needs a new version.

A publish that fails with `E404` on the `PUT`, after the line saying the provenance statement was published, is npm
refusing the job's OIDC token: the trusted publisher on the package does not match the workflow, or does not allow
`npm publish`. npm compares the repository with GitHub's case-sensitively, so `orivonbrowser/orivon-shim` refuses a job
of `OrivonBrowser/orivon-shim`. `npm trust list @orivon/shim` (npm 11.21 or later, with the second factor) prints the
setting and its permissions. npm writes its own reason only to its verbose log, as `OIDC token exchange error - ...`;
`package not found` there means no setting matched the job. Once the setting is right, rerun only the failed job
(`gh run rerun <run id> --failed`): npm accepted nothing, so the version is still free.

## The first publish, by hand and once

npm attaches a trusted publisher to a package that exists, so `0.1.0`, the first version, is published from a laptop.
Do not publish a GitHub release for `v0.1.0`: `release.yml` would try to publish a version npm already holds. A tag alone
starts nothing.

1. Push `main` to `OrivonBrowser/orivon-shim`, wait for CI to pass, then tag the commit and push the tag:
   `git tag v0.1.0 && git push origin v0.1.0`.
2. Create the `orivon` organisation on npmjs.com (<https://www.npmjs.com/org/create>; the free plan holds public
   packages). The account that publishes must be a member of it with publish rights, and has two-factor authentication
   on.
3. Log in: `npm login`.
4. In a clean checkout of the tag, publish:

   ```sh
   git clone --branch v0.1.0 --depth 1 https://github.com/OrivonBrowser/orivon-shim.git
   cd orivon-shim
   npm publish --access public
   ```

   npm asks for the one-time code of the second factor (`--otp=<code>` passes it). A publish from a laptop carries no
   provenance. `npm view @orivon/shim` shows the package once it is up.
5. On npmjs.com open the package `@orivon/shim`, Settings, Trusted Publisher, and choose GitHub Actions:
   - Organization or user: `OrivonBrowser`, in that case
   - Repository: `orivon-shim`
   - Workflow filename: `release.yml`
   - Environment: empty
   - Permission: publish. `release.yml` runs `npm publish`, which a setting that allows only a staged publish refuses.

   From a terminal, the same setting is
   `npm trust github @orivon/shim --repo OrivonBrowser/orivon-shim --file release.yml --allow-publish`.
   npm does not check the setting when it is saved, so a typo shows only at the next release. npm's documentation says
   a new setting expires unless its first publish succeeds within 2 days: release `0.1.1` soon after, or save the
   setting again.
6. Optional: on the same Settings page, under Publishing access, choose "Require two-factor authentication and
   disallow tokens", so that only trusted publishing and a person with the second factor can publish.

From then on, a version is released as in the section above.
