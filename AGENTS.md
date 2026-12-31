- Prefix each new migration marker with eight unused random lowercase hex characters followed by an underscore. Never rename or reuse existing markers.

## Data at boundaries

- Validate and parse input where it enters the system, including HTTP requests, upstream responses, environment variables, files and database reads. Turn each value into a typed value at that point.
- Treat a missing or malformed optional value from an upstream service as absent, not as an error. Reject invalid required values with a clear error.
- Keep raw text out of inner code. Code past the boundary works only with parsed values and does not parse them again.
- Store parsed facts in typed columns. Do not store text built for display.
- Build display text from stored facts when the response is built, using one shared formatter for every view that shows the value.

## Versioning before a commit

- Before each commit, review its intended changes for user impact. Users include anyone who installs the addon or runs the server.
- Bump `apps/backend/VERSION` for every commit that changes behavior users can observe, even if the current version has not been released. Do not bump it for internal changes only.
- Choose the SemVer bump for the changes in that commit using the [release guide](RELEASING.md#choose-a-version).
- Include the version bump and a new `CHANGELOG.md` version section in the same commit as the user visible change.
- Run `npm run test:backend` before committing a version update. Merging a new version to `main` publishes it, so CI creates the release tag. Do not push release tags.
