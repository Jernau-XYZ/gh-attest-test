# gh-attest-test

A scratch repository for exercising GitHub Actions build-provenance attestations.

On each push to `main`, the workflow:

1. packages the app in `app/` into `app.zapp` (a gzip'd USTAR tar of the app files
   plus a generated `zapp.json` manifest), via `make-zapp.mjs`,
2. signs a Sigstore build-provenance attestation over the exact `app.zapp` bytes
   with `actions/attest-build-provenance`, and
3. publishes `app.zapp` as a release asset.

The manifest's `source` (repo / workflow / ref) and monotonic `version` come from
`GITHUB_WORKFLOW_REF` and `GITHUB_RUN_NUMBER`, the same run the attestation is
issued for, so a consumer can verify the attested artifact against a pinned source
identity and resolve the packaged app.

The app itself lives in `app/` (`app/index.html` is the entrypoint); everything at
the repo root is build tooling and is not part of the package.

Verify a downloaded asset with:

```bash
gh attestation verify app.zapp --repo Jernau-XYZ/gh-attest-test
```
