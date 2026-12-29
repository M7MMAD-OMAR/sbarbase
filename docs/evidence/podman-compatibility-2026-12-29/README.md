# Podman compatibility probes, 2026-12-29

The measured records behind [the compatibility table](../../engineering/PODMAN-COMPATIBILITY.md): the probe scripts (the files without an extension), what each printed on the second machine (`*.out`), and the source inventory the probes were designed from (`docker-inventory.md`).

- Machine: Fedora 45 Server, rootful Podman 6.2.1, SELinux enforcing, netavark, firewalld, crun 1.31-1.fc45, systemd 262.
- CLI: the real `docker:29-cli` 29.8.2, run as `docker --host unix:///run/podman/podman.sock` through `sudo env -i`; the Compose plugin v5.8.1 for the preflight run.
- Objects: every probe created and removed only `sbr-probe-*` containers, networks and volumes and one nft table named `sbrprobe`; each ends with a leftover count of zero.
- One change before committing: the user name of the second machine is replaced by `<user>` where it appeared (in lines of four outputs and in the inventory). Nothing else was edited.
- `podman-build-warm-store-review.md` records one further measurement taken during the independent review of the build fix, not by a probe script.
