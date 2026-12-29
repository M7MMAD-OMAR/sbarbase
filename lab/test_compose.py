"""The Docker install: the compose settings the control plane depends on stay in place."""
from pathlib import Path
import shlex
import shutil
import socket
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent


class ComposeTests(unittest.TestCase):
    def setUp(self):
        self.compose = (ROOT / 'compose.yaml').read_text()

    def test_the_supervisor_is_never_process_one(self):
        # lab/parent_bound.py refuses a parent of pid 1.
        self.assertIn('init: true', self.compose)

    def test_paths_and_loopback_mean_the_same_inside_and_outside(self):
        self.assertIn('network_mode: host', self.compose)
        self.assertIn(
            '      - type: bind\n'
            '        source: ${SBARBASE_ROOT:-${PWD}}\n'
            '        target: ${SBARBASE_ROOT:-${PWD}}\n'
            '        bind:\n'
            '          create_host_path: false', self.compose)
        self.assertIn('SBARBASE_ROOT: ${SBARBASE_ROOT:-${PWD}}', self.compose)

    def test_the_daemon_and_its_disk_are_reachable(self):
        self.assertIn(
            '      - type: bind\n'
            '        source: ${SBARBASE_DOCKER_SOCKET:-/var/run/docker.sock}\n'
            '        target: /var/run/docker.sock\n'
            '        bind:\n'
            '          create_host_path: false', self.compose)
        self.assertIn(
            '      - type: bind\n'
            '        source: ${SBARBASE_DOCKER_DATA_ROOT:-/var/lib/docker}\n'
            '        target: ${SBARBASE_DOCKER_DATA_ROOT:-/var/lib/docker}\n'
            '        read_only: true\n'
            '        bind:\n'
            '          create_host_path: false', self.compose)
        self.assertEqual(self.compose.count('create_host_path: false'), 3)
        self.assertEqual(self.compose.count('      - type: bind'), 3)
        self.assertIn('DOCKER_HOST: unix:///var/run/docker.sock', self.compose)
        self.assertIn('DOCKER_CONTEXT: ""', self.compose)

    def test_a_failed_upgrade_is_restarted_on_the_previous_version(self):
        # lab/upgrade.py moves the checkout back and the supervisor exits 1; the restart
        # policy is what starts the previous version.
        self.assertIn('restart: unless-stopped', self.compose)
        self.assertIn('Restart=on-failure', (ROOT / 'deploy' / 'sbarbase.service').read_text())

    def test_a_stop_leaves_time_to_stop_every_service(self):
        self.assertIn('stop_grace_period: 3m', self.compose)

    def test_the_image_carries_the_tested_interpreter(self):
        dockerfile = (ROOT / 'Dockerfile').read_text()
        # Fully qualified names: under Buildah a short name depends on the local store state.
        self.assertIn('FROM docker.io/library/ubuntu:26.04@sha256:', dockerfile)
        self.assertIn('python3-cryptography', dockerfile)
        self.assertIn('COPY --from=docker.io/oven/bun:1.3.14@sha256:', dockerfile)
        self.assertIn('COPY --from=docker.io/library/docker:29-cli@sha256:', dockerfile)
        start = (ROOT / 'deploy/container/start.sh').read_text()
        self.assertIn('exec /usr/bin/python3 lab/dev.py', start)
        # A clean host has none of the pinned images; the supervisor does not pull them.
        self.assertLess(start.index('install_server.py images'), start.index('lab/dev.py'))
        # The upgrade guard runs before anything of the checked out version, bun install included.
        self.assertLess(start.index('.lab/upgrades/guard.py'), start.index('bun install'))
        self.assertLess(start.index('lab/upgrade_guard.py'), start.index('bun install'))
        self.assertLess(start.index('SBARBASE_GUARDED=1'), start.index('lab/dev.py'))
        self.assertIn('set -eu', start)

    def test_the_controller_inherits_the_selected_engine_profile(self):
        # deploy/compose.sh passes SBARBASE_DOCKER_PROFILE; a bare Compose use keeps local-v1.
        self.assertIn('SBARBASE_DOCKER_PROFILE: ${SBARBASE_DOCKER_PROFILE:-local-v1}', self.compose)

    def test_podman_v1_sources_defaults_and_override_file(self):
        launcher = (ROOT / 'deploy/compose.sh').read_text()
        preflight = (ROOT / 'deploy/host-preflight.sh').read_text()
        override = (ROOT / 'compose.podman.yaml').read_text()
        for text in (launcher, preflight):
            self.assertIn('/run/podman/podman.sock', text)
            self.assertIn('/var/lib/containers/storage', text)
        self.assertIn('set -- -f "$checkout/compose.podman.yaml" "$@"', launcher)
        self.assertIn('SBARBASE_DOCKER_PROFILE="$profile"', launcher)
        # The override file changes exactly one thing: the SELinux label the controller needs.
        self.assertIn('security_opt: [label=disable]', override)
        self.assertIn('sbarbase:', override)
        for absent in ('environment', 'volumes', 'image', 'build', 'network_mode'):
            self.assertNotIn(absent, override)


class LauncherTests(unittest.TestCase):
    """The fixed launcher argv and environment, with an inert docker command."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='sb-compose-launcher-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.checkout = self.base / 'checkout'
        (self.checkout / 'deploy').mkdir(parents=True)
        shutil.copy2(ROOT / 'deploy' / 'compose.sh', self.checkout / 'deploy' / 'compose.sh')
        shutil.copy2(ROOT / 'compose.yaml', self.checkout / 'compose.yaml')
        shutil.copy2(ROOT / 'compose.podman.yaml', self.checkout / 'compose.podman.yaml')
        self.sock = socket.socket(socket.AF_UNIX)
        self.socket_path = self.base / 'engine.sock'
        self.sock.bind(str(self.socket_path))
        self.addCleanup(self.sock.close)
        self.bin = self.base / 'bin'
        self.bin.mkdir()
        self.calls = self.base / 'calls'
        self.profile_file = self.base / 'profile'
        self.data_root_file = self.base / 'data-root'
        # The launcher scrubs the environment, so the double bakes its output paths.
        docker = self.bin / 'docker'
        docker.write_text('#!/bin/sh\n'
                          'printf \'%s\\n\' "$*" >> ' + shlex.quote(str(self.calls)) + '\n'
                          'printf \'%s\' "$SBARBASE_DOCKER_PROFILE" > ' + shlex.quote(str(self.profile_file)) + '\n'
                          'printf \'%s\' "$SBARBASE_DOCKER_DATA_ROOT" > ' + shlex.quote(str(self.data_root_file)) + '\n')
        docker.chmod(0o755)

    def run_launcher(self, command, profile_value=None):
        env = {'PATH': str(self.bin) + ':/usr/bin:/bin', 'LC_ALL': 'C',
               'SBARBASE_ROOT': str(self.checkout), 'SBARBASE_DOCKER_SOCKET': str(self.socket_path)}
        if profile_value is not None:
            env['SBARBASE_DOCKER_PROFILE'] = profile_value
        result = subprocess.run([str(self.checkout / 'deploy' / 'compose.sh'), command], env=env,
                                capture_output=True, text=True, timeout=20, cwd=self.checkout)
        argv = self.calls.read_text().splitlines() if self.calls.exists() else []
        return result, argv

    def test_podman_v1_launcher_pins_both_sources_the_profile_and_the_data_root(self):
        result, argv = self.run_launcher('down', 'podman-v1')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.profile_file.read_text(), 'podman-v1')
        # The data root default follows the podman graph root; down never resolves it.
        self.assertEqual(self.data_root_file.read_text(), '/var/lib/containers/storage')
        arguments = argv[-1].split()
        self.assertEqual(arguments[-1], 'down')
        self.assertEqual(arguments[0], '--host')
        self.assertEqual(arguments[1], 'unix://' + str(self.socket_path))
        self.assertEqual(arguments[arguments.index('--env-file') + 1], '/dev/null')
        self.assertEqual(arguments.count('-f'), 2)
        self.assertEqual(arguments[arguments.index('-f') + 1], str(self.checkout / 'compose.yaml'))
        self.assertEqual(arguments[arguments.index('-f', arguments.index('-f') + 1) + 1], str(self.checkout / 'compose.podman.yaml'))

    def test_local_v1_launcher_argv_is_unchanged(self):
        result, argv = self.run_launcher('down')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.profile_file.read_text(), 'local-v1')
        self.assertEqual(self.data_root_file.read_text(), '/var/lib/docker')
        arguments = argv[-1].split()
        self.assertEqual(arguments[-1], 'down')
        self.assertEqual(arguments.count('-f'), 1)
        self.assertEqual(arguments[arguments.index('-f') + 1], str(self.checkout / 'compose.yaml'))
        self.assertNotIn('compose.podman.yaml', self.calls.read_text())

    def test_unknown_profile_refuses_without_touching_the_engine(self):
        result, argv = self.run_launcher('down', 'other-v1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('[unknown_docker_profile]', result.stderr)
        self.assertEqual(argv, [])


if __name__ == '__main__':
    unittest.main()
