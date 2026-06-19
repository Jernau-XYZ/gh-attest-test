# gh-attest-test

A scratch repository for exercising GitHub Actions build-provenance attestations:
each push to `main` builds `artifact.tar.gz`, signs a Sigstore attestation over it
with `actions/attest-build-provenance`, and publishes it as a release asset.

Verify a downloaded asset with:

```bash
gh attestation verify artifact.tar.gz --repo Jernau-XYZ/gh-attest-test
```
