# Releasing Stream Mate

The version lives in [`apps/backend/VERSION`](apps/backend/VERSION) as a plain `X.Y.Z` line. The addon manifest shows it in Stremio, and CI reads it to tag releases.

## Choose a version

For each commit that changes behavior users can observe, bump the current version even if it has not been released. Choose the highest SemVer bump that applies to the changes in that commit, regardless of the commit message:

| Change                                               | Bump  |
| ---------------------------------------------------- | ----- |
| Remove or break existing behavior                    | Major |
| Add new behavior without breaking existing behavior  | Minor |
| Fix or improve existing behavior without breaking it | Patch |

Users include anyone who installs the addon or runs the server, so changes to install URLs, environment variables, the admin API and the Docker image count. Internal changes that users cannot observe do not need a bump or release notes.

1. Update `apps/backend/VERSION`.
2. Add a section at the top of [CHANGELOG.md](CHANGELOG.md) with a plain `## X.Y.Z` heading that matches `VERSION`. Describe what users will notice under headings such as `### Added`, `### Changed`, or `### Fixed`.
3. Run `npm run test:backend` and commit the version and changelog together with the change. The version test fails if `VERSION` is not in `X.Y.Z` format or the first changelog heading does not match it. It does not decide whether a bump is needed.

## Publish

Merging a new version to `main` publishes it. After the checks pass, CI reads `VERSION`. If the tag `vX.Y.Z` does not exist yet, CI:

1. Pushes the Docker image with the `X.Y.Z` and `X.Y` tags, plus the usual `main` and `sha-` tags.
2. Pushes the Git tag `vX.Y.Z` on that commit.

Pushes that keep the same version only update the `main` and `sha-` image tags. Runs on `main` queue so they publish in push order. GitHub keeps only the newest waiting run, so if several pushes land while one run is in progress, only the last of them is built. A version bump in a skipped push is never tagged when a later push in the same batch bumps the version again. Do not push release tags by hand. A tag pushed with the GitHub Actions token does not start another workflow run, so CI builds the release in the same run.
