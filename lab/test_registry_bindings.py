"""Every sha256 in the capability registry must match the file it binds.

A binding in deploy/capabilities/registry.json pins one configuration, lock,
schema or fixture file by SHA-256. deploy/verify/capability_registry.py
refuses every registry load and every proof while any binding is stale, so
one forgotten refresh breaks the capability registry tests, the plan
acceptance tests and every acceptance command at once. The catalog schema
drifted this way through releases 0.13.0 to 0.13.11 and nobody noticed,
because the full suite runs nowhere before a release.

This guard reads only the registry and the bound files, no Docker, and fails
once listing every stale binding with the recorded and actual digest and the
refresh command.
"""
import hashlib
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / 'deploy/capabilities/registry.json'


def stale_bindings():
    """Return one line per binding whose recorded sha256 differs from the file."""
    registry = json.loads(REGISTRY.read_text(encoding='utf-8'))
    stale = []
    for item in registry['bindings']:
        path = ROOT / item['path']
        if not path.is_file():
            stale.append(f"{item['id']}: {item['path']} is missing")
            continue
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != item['sha256']:
            stale.append(f"{item['id']}: {item['path']} records sha256 "
                         f"{item['sha256']} but the file hashes to {actual}")
    return stale


class RegistryBindingTests(unittest.TestCase):
    def test_every_binding_matches_the_bound_file(self):
        self.assertEqual(
            stale_bindings(), [],
            'stale capability registry bindings; refresh each one by hashing the '
            'named file (sha256sum <path>) and recording that digest on the '
            'binding in deploy/capabilities/registry.json; a changed binding '
            'requires fresh evidence, see deploy/capabilities/README.md')


if __name__ == '__main__':
    unittest.main()
