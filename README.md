# gh-attest-test

A scratch repository for exercising GitHub Actions build-provenance attestations.

On each push to `main`, the workflow:

1. packages the app in `app/` into `app.zapp` (a gzip'd USTAR tar of the app files
   plus a generated `zapp.json` manifest), via `make-zapp.mjs`,
2. signs a Sigstore build-provenance attestation over the exact `app.zapp` bytes
   with `actions/attest-build-provenance`, and
3. force-pushes `app.zapp` to the `zapp-dist` branch.

The manifest's `source` (repo / workflow / ref) and monotonic `version` come from
`GITHUB_WORKFLOW_REF` and `GITHUB_RUN_NUMBER`, the same run the attestation is
issued for, so a consumer can verify the attested artifact against a pinned source
identity and resolve the packaged app.

A browser consumer fetches the bytes from a commit-pinned raw URL — it reads the
head commit of `zapp-dist` and then
`https://raw.githubusercontent.com/Jernau-XYZ/gh-attest-test/<sha>/app.zapp`. Both
hops are CORS-enabled and reflect a push immediately; a commit-pinned raw path is
never served stale (a GitHub release-asset download sends no CORS header).

The app itself lives in `app/` (`app/index.html` is the entrypoint); everything at
the repo root is build tooling and is not part of the package.
