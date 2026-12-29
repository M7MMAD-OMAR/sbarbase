"""Local daemon policy refuses endpoint, data and mount ambiguities."""
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import docker_profile as profile


class ProfileTests(unittest.TestCase):
    def setUp(self):
        self.env = {'SBARBASE_DOCKER_PROFILE': 'local-v1', 'SBARBASE_CONTAINER': '1', 'DOCKER_HOST': 'unix:///var/run/docker.sock',
                    'SBARBASE_COMPOSE_PROJECT': 'fixture'}
        self.profile = profile.from_environment(self.env)
        self.info = {'ID': 'daemon-a', 'OSType': 'linux', 'DockerRootDir': '/var/lib/docker',
                     'OperatingSystem': 'Ubuntu', 'SecurityOptions': []}

    def test_paths_with_spaces_and_normalization(self):
        value = profile.from_environment(dict(self.env, SBARBASE_DOCKER_DATA_ROOT='/srv/docker data/../docker data/',
                                              SBARBASE_DOCKER_SOCKET='/run/custom socket.sock'))
        self.assertEqual(value.data_root, '/srv/docker data')
        self.assertEqual(value.socket, '/run/custom socket.sock')
        for value in ('relative', '/', '/srv/../', '/srv/\nroot'):
            with self.subTest(value=value), self.assertRaises(profile.ProfileError):
                profile.from_environment(dict(self.env, SBARBASE_DOCKER_DATA_ROOT=value))

    def test_context_and_remote_endpoint_refuse(self):
        for change in ({'DOCKER_CONTEXT': 'other'}, {'DOCKER_HOST': 'tcp://localhost:2375'},
                       {'DOCKER_TLS_VERIFY': '1'}, {'DOCKER_HOST': 'unix:///run/other.sock'}):
            with self.subTest(change=change), self.assertRaises(profile.ProfileError):
                profile.from_environment(dict(self.env, **change))

    def test_daemon_root_identity_and_supported_profile(self):
        self.assertEqual(profile.validate_daemon(self.profile, self.info), 'daemon-a')
        for change in ({'DockerRootDir': '/different'}, {'ID': ''}, {'OSType': 'windows'},
                       {'OperatingSystem': 'Docker Desktop'}, {'SecurityOptions': ['name=rootless']}):
            with self.subTest(change=change), self.assertRaises(profile.ProfileError):
                profile.validate_daemon(self.profile, dict(self.info, **change))

    def mounts(self):
        return {'Id': 'a' * 64, 'State': {'Running': True},
                'Config': {'WorkingDir': str(profile.Path.cwd()), 'Labels': {'com.docker.compose.project': 'fixture', 'com.docker.compose.service': 'sbarbase'}},
                'HostConfig': {'Privileged': False, 'Runtime': 'runc', 'NetworkMode': 'host', 'CgroupnsMode': 'host'},
                'AppArmorProfile': '',
                'Mounts': [
            {'Type': 'bind', 'Source': '/var/lib/docker', 'Destination': '/var/lib/docker', 'RW': False},
            {'Type': 'bind', 'Source': '/var/run/docker.sock', 'Destination': '/var/run/docker.sock', 'RW': True},
            {'Type': 'bind', 'Source': str(profile.Path.cwd()), 'Destination': str(profile.Path.cwd()), 'RW': True}]}

    def test_mounts_must_be_exact_readonly_root_and_local_socket(self):
        profile.controller_mounts(self.profile, self.mounts(), 'a' * 64)
        for field, value in (('RW', True), ('Type', 'volume'), ('Source', '/other')):
            info = self.mounts(); info['Mounts'][0][field] = value
            with self.subTest(field=field), self.assertRaises(profile.ProfileError):
                profile.controller_mounts(self.profile, info, 'a' * 64)
        info = self.mounts(); info['Mounts'].pop(1)
        with self.assertRaises(profile.ProfileError): profile.controller_mounts(self.profile, info, 'a' * 64)

    def test_alternative_controller_security_profiles_refuse(self):
        profile.controller_security(self.mounts())
        for key, value in (('Privileged', True), ('Runtime', 'runsc'), ('SecurityOpt', ['seccomp=unconfined']),
                           ('CapAdd', ['SYS_ADMIN']), ('NetworkMode', 'bridge'), ('CgroupnsMode', 'private')):
            with self.subTest(key=key):
                info = self.mounts(); info['HostConfig'][key] = value
                with self.assertRaises(profile.ProfileError): profile.controller_security(info)
        info = self.mounts(); info['AppArmorProfile'] = 'custom-policy'
        with self.assertRaises(profile.ProfileError): profile.controller_security(info)

    def test_podman_controller_security_expects_the_disabled_label_and_a_measured_runtime(self):
        # Podman 6.2.1 reports "oci" for every container, also for one started with
        # an explicit --runtime crun (measured on 2026-12-29 through the Docker API).
        info = self.mounts()
        info['HostConfig']['SecurityOpt'] = ['label=disable']
        info['HostConfig']['Runtime'] = 'oci'
        profile.controller_security(info, 'podman-v1')
        for runtime in ('crun', 'runc'):
            info['HostConfig']['Runtime'] = runtime
            with self.subTest(runtime=runtime): profile.controller_security(info, 'podman-v1')
        info['HostConfig']['Runtime'] = 'oci'
        info['AppArmorProfile'] = 'containers-default-0ae1f3e9aac72bd4.container'
        profile.controller_security(info, 'podman-v1')
        for key, value in (('SecurityOpt', None), ('SecurityOpt', []), ('SecurityOpt', ['seccomp=unconfined']),
                           ('SecurityOpt', ['label=disable', 'seccomp=unconfined']),
                           ('Runtime', 'runsc'), ('Runtime', 'kata-qemu'), ('Runtime', ''), ('CapAdd', ['SYS_ADMIN']),
                           ('NetworkMode', 'bridge'), ('CgroupnsMode', 'private')):
            with self.subTest(key=key):
                broken = self.mounts(); broken['HostConfig']['SecurityOpt'] = ['label=disable']
                broken['HostConfig'][key] = value
                with self.assertRaisesRegex(profile.ProfileError, 'controller_security_profile_unvalidated'):
                    profile.controller_security(broken, 'podman-v1')
        for apparmor in (None, 'custom-policy'):
            broken = self.mounts(); broken['HostConfig']['SecurityOpt'] = ['label=disable']
            broken['AppArmorProfile'] = apparmor
            with self.subTest(apparmor=apparmor), self.assertRaisesRegex(profile.ProfileError, 'controller_security_profile_unvalidated'):
                profile.controller_security(broken, 'podman-v1')
        # The disabled label stays a podman-v1 requirement: local-v1 keeps refusing it.
        local = self.mounts(); local['HostConfig']['SecurityOpt'] = ['label=disable']
        with self.assertRaisesRegex(profile.ProfileError, 'controller_security_profile_unvalidated'):
            profile.controller_security(local, 'local-v1')

    def test_checkout_bind_and_working_directory_are_exact(self):
        cwd = str(profile.Path.cwd())
        profile.controller_checkout(self.mounts(), cwd)
        for info in (dict(self.mounts(), Config={'WorkingDir': '/other'}),
                     dict(self.mounts(), Mounts=[])):
            with self.subTest(info=info), self.assertRaises(profile.ProfileError):
                profile.controller_checkout(info, cwd)

    def test_controller_identity_is_exact_and_hostname_independent(self):
        info = self.mounts()
        info['Config']['Hostname'] = 'custom-name'
        profile.controller_mounts(self.profile, info, 'a' * 64)
        for key, value in (('Id', 'b' * 64), ('State', {'Running': False}), ('Config', {'Labels': {}})):
            with self.subTest(key=key), self.assertRaises(profile.ProfileError):
                profile.controller_mounts(self.profile, dict(info, **{key: value}), 'a' * 64)

    def test_host_cgroup_identity_formats_and_private_namespace_refusal(self):
        identity = 'a' * 64
        for text in ('0::/system.slice/docker-' + identity + '.scope',
                     '4:cpu:/docker/' + identity + '\n5:memory:/docker/' + identity,
                     '0::/docker/' + identity + '/child'):
            self.assertEqual(profile.controller_id(text), identity)
        for text in ('0::/', 'invalid', '0::/docker/' + identity + '/docker/' + 'b' * 64, '0::/docker/' + identity + '\n4:cpu:/docker/' + 'b' * 64):
            with self.subTest(text=text), self.assertRaises(profile.ProfileError):
                profile.controller_id(text)

    def test_podman_cgroup_identity_is_recognized_only_under_podman_v1(self):
        identity = 'a' * 64
        text = '0::/machine.slice/libpod-' + identity + '.scope/container'
        self.assertEqual(profile.controller_id(text, profile_name='podman-v1'), identity)
        for selection in ('local-v1', None):
            with self.subTest(selection=selection), patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': selection} if selection else {}, clear=False):
                with self.assertRaisesRegex(profile.ProfileError, 'controller_identity_ambiguous'):
                    profile.controller_id(text)
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            self.assertEqual(profile.controller_id(text), identity)
            mixed = '0::/system.slice/docker-' + 'b' * 64 + '.scope\n' + text
            with self.assertRaisesRegex(profile.ProfileError, 'controller_identity_ambiguous'):
                profile.controller_id(mixed)

    def test_configured_native_endpoint_is_local_and_matches_socket(self):
        for env in ({'SBARBASE_DOCKER_PROFILE': 'bad'},
                    {'SBARBASE_DOCKER_PROFILE': 'local-v1', 'DOCKER_CONTEXT': 'remote'},
                    {'SBARBASE_DOCKER_SOCKET': '/run/custom.sock'},
                    {'SBARBASE_DOCKER_DATA_ROOT': '/srv/docker', 'DOCKER_HOST': 'ssh://remote'}):
            with self.subTest(env=env), self.assertRaises(profile.ProfileError):
                profile.from_environment(env)
        value = profile.from_environment({'SBARBASE_DOCKER_SOCKET': '/run/custom.sock',
                                          'DOCKER_HOST': 'unix:///run/custom.sock'})
        self.assertFalse(value.container)

    def test_validation_refuses_missing_root_before_device_consumption(self):
        with patch.object(profile, 'validate_capabilities'), \
                patch.object(profile, 'docker_json', side_effect=[self.info, [self.mounts()]]), \
                patch.object(profile, 'controller_id', return_value='a' * 64), \
                patch.object(profile, 'controller_mounts'), \
                patch.object(profile.Path, 'is_dir', return_value=False):
            with self.assertRaisesRegex(profile.ProfileError, 'docker_data_root_unavailable'):
                profile.validated_identity(self.profile)

    def test_the_info_record_is_returned_with_the_identity_from_one_call(self):
        # resource_policy.device derives the engine identity from the record the
        # validation fetched, so one validation stays one `docker info` on the host.
        host = profile.DockerProfile('/var/lib/docker', '/var/run/docker.sock', False)
        with patch.object(profile, 'validate_capabilities'), \
                patch.object(profile, 'docker_json', return_value=self.info) as calls, \
                patch.object(profile.Path, 'is_dir', return_value=True):
            self.assertEqual(profile.validated_info(host), self.info)
            self.assertEqual(profile.validated_identity(host), 'daemon-a')
        self.assertEqual([call.args for call in calls.call_args_list],
                         [('info', '--format', '{{json .}}')] * 2)
        with patch.object(profile, 'validate_capabilities'), \
                patch.object(profile, 'docker_json', return_value=dict(self.info, ID='')), \
                patch.object(profile.Path, 'is_dir', return_value=True):
            with self.assertRaisesRegex(profile.ProfileError, 'daemon_identity_missing'):
                profile.validated_info(host)

    def test_capability_bridge_passes_the_selected_profile_and_pass_line(self):
        selected = profile.DockerProfile(profile.PODMAN_ROOT, profile.PODMAN_SOCKET, True, 'fixture', 'podman-v1')
        for chosen, line in ((selected, 'podman-v1'), (self.profile, 'local-v1')):
            with patch.dict('os.environ', {}, clear=True), patch.object(profile.subprocess, 'run') as probe:
                probe.return_value = SimpleNamespace(returncode=0, stdout=line + ' preflight passed; supported-profile acceptance unproven; production unproven\n', stderr='')
                profile.validate_capabilities(chosen)
                command, = probe.call_args.args
                self.assertEqual(command[0], '/bin/sh')
                self.assertEqual(probe.call_args.kwargs['env']['SBARBASE_DOCKER_PROFILE'], chosen.profile)
                self.assertEqual(probe.call_args.kwargs['env']['DOCKER_HOST'], profile.CONTROLLER_ENDPOINT)
                probe.return_value = SimpleNamespace(returncode=0, stdout='local-v1 preflight passed; supported-profile acceptance unproven; production unproven\n', stderr='')
                if chosen.profile == 'podman-v1':
                    with self.assertRaisesRegex(profile.ProfileError, 'host_capability_probe_invalid'):
                        profile.validate_capabilities(chosen)
                else:
                    profile.validate_capabilities(chosen)

    def test_configured_predicate_and_container_marker_contract(self):
        self.assertFalse(profile.configured({}))
        for env in ({'SBARBASE_DOCKER_PROFILE': 'local-v1'}, {'SBARBASE_CONTAINER': '1'},
                    {'SBARBASE_DOCKER_DATA_ROOT': '/srv/data'}, {'SBARBASE_DOCKER_SOCKET': '/run/socket'}):
            self.assertTrue(profile.configured(env))
        for env in ({'SBARBASE_CONTAINER': '1', 'DOCKER_HOST': profile.CONTROLLER_ENDPOINT},
                    {'SBARBASE_CONTAINER': 'true'}, {'SBARBASE_CONTAINER': '0'}):
            with self.subTest(env=env), self.assertRaises(profile.ProfileError):
                profile.from_environment(env)

    def test_podman_environment_defaults_and_endpoint_rules(self):
        selected = profile.from_environment({'SBARBASE_DOCKER_PROFILE': 'podman-v1'})
        self.assertEqual((selected.data_root, selected.socket, selected.container, selected.profile),
                         (profile.PODMAN_ROOT, profile.PODMAN_SOCKET, False, 'podman-v1'))
        local = profile.from_environment({'SBARBASE_DOCKER_PROFILE': 'local-v1'})
        self.assertEqual((local.data_root, local.socket, local.profile),
                         (profile.DEFAULT_ROOT, profile.DEFAULT_SOCKET, 'local-v1'))
        custom = profile.from_environment({'SBARBASE_DOCKER_PROFILE': 'podman-v1',
                                          'SBARBASE_DOCKER_SOCKET': '/run/podman/custom.sock',
                                          'SBARBASE_DOCKER_DATA_ROOT': '/srv/containers/storage',
                                          'DOCKER_HOST': 'unix:///run/podman/custom.sock'})
        self.assertEqual((custom.data_root, custom.socket), ('/srv/containers/storage', '/run/podman/custom.sock'))
        controller = profile.from_environment({'SBARBASE_DOCKER_PROFILE': 'podman-v1', 'SBARBASE_CONTAINER': '1',
                                              'DOCKER_HOST': profile.CONTROLLER_ENDPOINT})
        self.assertTrue(controller.container)
        for env in ({'SBARBASE_DOCKER_PROFILE': 'other'},
                    {'SBARBASE_DOCKER_PROFILE': 'podman-v1', 'DOCKER_HOST': 'tcp://localhost:2375'},
                    {'SBARBASE_DOCKER_PROFILE': 'podman-v1', 'SBARBASE_DOCKER_SOCKET': '/run/podman/custom.sock'},
                    {'SBARBASE_DOCKER_PROFILE': 'podman-v1', 'SBARBASE_CONTAINER': '1',
                     'DOCKER_HOST': 'unix:///run/podman/podman.sock'},
                    {'SBARBASE_DOCKER_PROFILE': 'podman-v1', 'SBARBASE_CONTAINER': '1'},
                    {'SBARBASE_CONTAINER': '1'}):
            with self.subTest(env=env), self.assertRaises(profile.ProfileError):
                profile.from_environment(env)

    def test_malformed_daemon_and_inspection_objects_are_named_refusals(self):
        for info in ([], None, 'value', dict(self.info, SecurityOptions=None), dict(self.info, SecurityOptions='rootless'), dict(self.info, SecurityOptions=[None])):
            with self.subTest(info=info), self.assertRaises(profile.ProfileError):
                profile.validate_daemon(self.profile, info)
        for info in ([], None, 'value', {'Config': []}, {'Config': {'Labels': []}},
                     dict(self.mounts(), Mounts={}), dict(self.mounts(), Mounts=[None]),
                     dict(self.mounts(), State='running')):
            with self.subTest(info=info), self.assertRaises(profile.ProfileError):
                profile.controller_mounts(self.profile, info, 'a' * 64)


class RuntimeProfileTests(unittest.TestCase):
    def write_runtime(self, text):
        import tempfile
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = profile.Path(directory.name)
        (root / 'lab').mkdir()
        (root / 'lab' / 'resource_policy.py').write_text(text)
        return root

    def runtime(self, root=profile.DEFAULT_ROOT):
        return profile.DockerProfile(root, profile.DEFAULT_SOCKET, True, 'fixture')

    def podman_runtime(self, root=profile.PODMAN_ROOT):
        return profile.DockerProfile(root, profile.PODMAN_SOCKET, True, 'fixture', 'podman-v1')

    def test_default_root_allows_valid_historical_runtime(self):
        profile.runtime_profile(self.runtime(), self.write_runtime("VOLUME_ROOT = '/var/lib/docker'\n"))

    def test_custom_root_refuses_older_or_malformed_runtime(self):
        for text in ("VOLUME_ROOT = '/var/lib/docker'\n", 'def malformed(:\n',
                     "DOCKER_PROFILE_VERSION = 'other'\n", "DOCKER_PROFILE_VERSION = compute()\n",
                     "def helper():\n    DOCKER_PROFILE_VERSION = 'local-v1'\n"):
            with self.subTest(text=text), self.assertRaisesRegex(profile.ProfileError, 'unsupported_runtime_profile'):
                profile.runtime_profile(self.runtime('/srv/custom root'), self.write_runtime(text))

    def test_marker_is_literal_and_checkout_side_effects_are_never_run(self):
        root = self.write_runtime("raise RuntimeError('must never import')\nDOCKER_PROFILE_VERSION = 'local-v1'\n")
        profile.runtime_profile(self.runtime('/srv/custom root'), root)

    def test_reassigned_marker_refuses(self):
        root = self.write_runtime("DOCKER_PROFILE_VERSION = 'local-v1'\nDOCKER_PROFILE_VERSION = 'other'\n")
        with self.assertRaisesRegex(profile.ProfileError, 'unsupported_runtime_profile'):
            profile.runtime_profile(self.runtime('/srv/custom root'), root)

    def test_default_root_still_refuses_malformed_runtime(self):
        with self.assertRaisesRegex(profile.ProfileError, 'unsupported_runtime_profile'):
            profile.runtime_profile(self.runtime(), self.write_runtime('def malformed(:\n'))

    def test_podman_runtime_requires_the_podman_marker(self):
        root = self.write_runtime("DOCKER_PROFILE_VERSION = 'local-v1'\nPODMAN_PROFILE_VERSION = 'podman-v1'\n")
        profile.runtime_profile(self.podman_runtime(), root)
        profile.runtime_profile(self.podman_runtime(profile.DEFAULT_ROOT), root)
        for text in ("DOCKER_PROFILE_VERSION = 'local-v1'\n", "PODMAN_PROFILE_VERSION = 'local-v1'\n",
                     "PODMAN_PROFILE_VERSION = 'podman-v1'\nPODMAN_PROFILE_VERSION = 'other'\n",
                     "def helper():\n    PODMAN_PROFILE_VERSION = 'podman-v1'\n"):
            with self.subTest(text=text), self.assertRaisesRegex(profile.ProfileError, 'unsupported_runtime_profile'):
                profile.runtime_profile(self.podman_runtime(), self.write_runtime(text))

    def test_the_baked_local_v1_validator_still_admits_this_checkout(self):
        checkout = profile.Path(__file__).resolve().parent.parent
        profile.runtime_profile(self.runtime('/srv/custom root'), checkout)
        profile.runtime_profile(self.podman_runtime(), checkout)

    def test_cli_modes_keep_daemon_validation_separate_from_ast_read(self):
        root = self.write_runtime("DOCKER_PROFILE_VERSION = 'local-v1'\n")
        selected = self.runtime('/srv/custom root')
        with patch.object(profile, 'from_environment', return_value=selected), \
                patch.object(profile, 'validated_identity') as daemon:
            self.assertEqual(profile.main(['runtime', str(root)]), 0)
            daemon.assert_not_called()
            self.assertEqual(profile.main(['check']), 0)
            daemon.assert_called_once_with(selected)


class EngineIdentityTests(unittest.TestCase):
    """One stable identity per engine installation, behind the profile."""

    def podman_info(self, call):
        # Measured 2026-12-29 (probe2, verb): a different UUID on every call.
        ids = ('78e3659f' + 'a' * 24, 'ade4a2f4' + 'b' * 24, 'a2c06405' + 'c' * 24)
        return {'ID': ids[call], 'ServerVersion': '6.2.1', 'DockerRootDir': '/var/lib/containers/storage',
                'OSType': 'linux'}

    def test_podman_records_with_different_ids_give_one_identity(self):
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            self.assertEqual(profile.engine_identity(self.podman_info(0)), 'podman:6.2.1:/var/lib/containers/storage')
            self.assertEqual([profile.engine_identity(self.podman_info(call)) for call in range(3)],
                             ['podman:6.2.1:/var/lib/containers/storage'] * 3)

    def test_podman_identity_follows_the_installation_it_names(self):
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            moved = dict(self.podman_info(0), DockerRootDir='/srv/containers/storage')
            upgraded = dict(self.podman_info(0), ServerVersion='6.3.0')
            self.assertNotEqual(profile.engine_identity(moved), profile.engine_identity(self.podman_info(0)))
            self.assertNotEqual(profile.engine_identity(upgraded), profile.engine_identity(self.podman_info(0)))

    def test_local_v1_identity_is_the_daemon_id_exactly_as_before(self):
        info = {'ID': 'daemon-a'}
        self.assertEqual(profile.engine_identity(info), 'daemon-a')
        self.assertEqual(profile.engine_identity(info, 'local-v1'), 'daemon-a')
        self.assertEqual(profile.engine_identity(dict(info, ID='daemon-b')), 'daemon-b')

    def test_an_explicit_profile_name_overrides_the_environment(self):
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            self.assertEqual(profile.engine_identity({'ID': 'daemon-a'}, 'local-v1'), 'daemon-a')
            self.assertEqual(profile.engine_identity({'ID': 'daemon-a', 'ServerVersion': '6.2.1',
                                                      'DockerRootDir': '/var/lib/containers/storage'}),
                             'podman:6.2.1:/var/lib/containers/storage')

    def test_local_v1_a_changed_id_still_means_another_daemon(self):
        with patch.dict('os.environ', {}, clear=True):
            self.assertNotEqual(profile.engine_identity({'ID': 'daemon-a'}),
                                profile.engine_identity({'ID': 'daemon-b'}))

    def test_a_record_without_what_the_profile_needs_refuses(self):
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            for info in (None, 'info', {'ID': 'x'}, {'ID': 'x', 'ServerVersion': ''},
                         {'ID': 'x', 'ServerVersion': '6.2.1'}, {'ID': 'x', 'DockerRootDir': '/var/lib/containers/storage'}):
                with self.subTest(info=info), self.assertRaises(profile.ProfileError):
                    profile.engine_identity(info)
        with patch.dict('os.environ', {}, clear=True):
            for info in (None, 'info', {'ServerVersion': '25'}):
                with self.subTest(info=info), self.assertRaises(profile.ProfileError):
                    profile.engine_identity(info)


class RecordEnvTests(unittest.TestCase):
    """The record environment comparison ignores exactly Podman's injected entry."""

    def record(self, *extra):
        return {'Config': {'Env': ['JWT_SECRET=one', 'IMAGE_DEFAULT=two', *extra]}}

    def test_podman_injected_entry_is_ignored_and_nothing_else(self):
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            self.assertEqual(profile.record_env(self.record('container=podman')),
                             {'JWT_SECRET': 'one', 'IMAGE_DEFAULT': 'two'})
            self.assertEqual(profile.record_env(self.record('container=podman', 'OTHER=three')),
                             {'JWT_SECRET': 'one', 'IMAGE_DEFAULT': 'two', 'OTHER': 'three'})

    def test_a_differently_valued_container_entry_stays_and_is_compared(self):
        with patch.dict('os.environ', {'SBARBASE_DOCKER_PROFILE': 'podman-v1'}):
            self.assertEqual(profile.record_env(self.record('container=other')),
                             {'JWT_SECRET': 'one', 'IMAGE_DEFAULT': 'two', 'container': 'other'})

    def test_local_v1_record_is_taken_exactly_as_it_says(self):
        with patch.dict('os.environ', {}, clear=True):
            self.assertEqual(profile.record_env(self.record('container=podman')),
                             {'JWT_SECRET': 'one', 'IMAGE_DEFAULT': 'two', 'container': 'podman'})

    def test_malformed_records_refuse(self):
        for record in (None, 'record', {'Config': None}, {'Config': {'Env': 'JWT_SECRET=one'}}):
            with self.subTest(record=record), self.assertRaises(profile.ProfileError):
                profile.record_env(record)

