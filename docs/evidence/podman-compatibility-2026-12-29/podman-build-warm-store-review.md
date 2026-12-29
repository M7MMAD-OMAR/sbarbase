# The warm-store build, measured during the build review (2026-12-29)

Not a probe script: an observation of the independent review of the fully qualified image names (reviewer "rev-a" of the build checkpoint), recorded here because the build section of [the compatibility table](../../engineering/PODMAN-COMPATIBILITY.md) cites it.

What was run, on the same machine as the probes, with no TTY:

- `sudo podman build` of the root `Dockerfile` as it was at main 1d42058, reconstructed byte for byte by reverting the three registry prefixes and the comment (sha256 of the file: `440c118cb19f7d09f2771f57a28d7987540836933f81fba6603dbf5d90c5f46e`): exit 0 through all nine steps, with no pull and no resolution error at `COPY --from=oven/bun:1.3.14@sha256:...`.
- Why it succeeded where `podman-build-short-names.out` failed: by then root's store held the digest-pinned images (`podman images` listed `docker.io/oven/bun`, `docker.io/library/docker` and `docker.io/library/ubuntu`), and the short-name mode of the host is `enforcing`, so the short names resolved against the warm local store.

What the two records say together: without a TTY, Buildah fails a short name it cannot confirm, which is the case while the image is absent from the local store; the fully qualified spelling depends on neither the local store nor a TTY.
