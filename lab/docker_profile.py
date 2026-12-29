"""Read-only validation of the local Linux Docker and Podman engine profiles."""
from dataclasses import dataclass
import ast
import json
import os
import posixpath
import re
from pathlib import Path
import subprocess

DEFAULT_ROOT = '/var/lib/docker'
DEFAULT_SOCKET = '/var/run/docker.sock'
PODMAN_ROOT = '/var/lib/containers/storage'
PODMAN_SOCKET = '/run/podman/podman.sock'
CONTROLLER_ENDPOINT = 'unix:///var/run/docker.sock'
PROFILES = ('local-v1', 'podman-v1')


class ProfileError(RuntimeError):
    def __init__(self, reason, detail=None):
        super().__init__(detail or ('Docker profile refused: ' + reason +
                         '. Action: check the declared local-v1 inputs with deploy/compose.sh check; '
                         'use the candidate described in docs/engineering/HOST-PREFLIGHT.md.'))
        self.reason = reason


@dataclass(frozen=True)
class DockerProfile:
    data_root: str
    socket: str
    container: bool
    project: str = ''
    profile: str = 'local-v1'


def normalized_path(value, reason='invalid_absolute_path'):
    if not isinstance(value, str) or not value.startswith('/') or value.startswith('//') or any(ord(c) < 32 for c in value):
        raise ProfileError(reason)
    result = posixpath.normpath(value)
    if result == '/':
        raise ProfileError(reason)
    return result


def validate_endpoint(endpoint, env=None):
    env = os.environ if env is None else env
    if env.get('DOCKER_CONTEXT') or env.get('DOCKER_TLS') or env.get('DOCKER_TLS_VERIFY'):
        raise ProfileError('docker_endpoint_override')
    if not isinstance(endpoint, str) or not endpoint.startswith('unix:///'):
        raise ProfileError('local_unix_socket_required')
    return 'unix://' + normalized_path(endpoint[7:], 'invalid_docker_socket')


def configured(env=None):
    env = os.environ if env is None else env
    return any(env.get(name) for name in ('SBARBASE_DOCKER_PROFILE', 'SBARBASE_CONTAINER',
                                         'SBARBASE_DOCKER_DATA_ROOT', 'SBARBASE_DOCKER_SOCKET'))


def from_environment(env=None):
    env = os.environ if env is None else env
    selected = env.get('SBARBASE_DOCKER_PROFILE') or 'local-v1'
    if selected not in PROFILES:
        raise ProfileError('unknown_docker_profile')
    if env.get('SBARBASE_CONTAINER') not in (None, '', '1'):
        raise ProfileError('invalid_container_marker')
    container = env.get('SBARBASE_CONTAINER') == '1'
    if container and env.get('SBARBASE_DOCKER_PROFILE') not in PROFILES:
        raise ProfileError('container_profile_required')
    socket_default = PODMAN_SOCKET if selected == 'podman-v1' else DEFAULT_SOCKET
    root_default = PODMAN_ROOT if selected == 'podman-v1' else DEFAULT_ROOT
    root = normalized_path(env.get('SBARBASE_DOCKER_DATA_ROOT') or root_default, 'invalid_docker_data_root')
    socket = normalized_path(env.get('SBARBASE_DOCKER_SOCKET') or socket_default, 'invalid_docker_socket')
    if container:
        endpoint = validate_endpoint(env.get('DOCKER_HOST', ''), env)
        if endpoint != CONTROLLER_ENDPOINT:
            raise ProfileError('controller_endpoint_mismatch')
    else:
        endpoint = validate_endpoint(env.get('DOCKER_HOST') or 'unix://' + socket_default, env)
        if endpoint != 'unix://' + socket:
            raise ProfileError('host_endpoint_mismatch')
    return DockerProfile(root, socket, container, env.get('SBARBASE_COMPOSE_PROJECT', ''), selected)


def validate_daemon(profile, info):
    if not isinstance(info, dict):
        raise ProfileError('daemon_info_invalid')
    if info.get('OSType') != 'linux':
        raise ProfileError('linux_daemon_required')
    if 'docker desktop' in str(info.get('OperatingSystem', '')).lower():
        raise ProfileError('docker_desktop_unvalidated')
    options = info.get('SecurityOptions', [])
    if not isinstance(options, list) or any(not isinstance(value, str) for value in options):
        raise ProfileError('daemon_security_options_invalid')
    if any('rootless' in value.lower() for value in options):
        raise ProfileError('rootless_daemon_unvalidated')
    if normalized_path(info.get('DockerRootDir'), 'daemon_data_root_missing') != profile.data_root:
        raise ProfileError('docker_data_root_mismatch')
    daemon_id = info.get('ID')
    if not isinstance(daemon_id, str) or not daemon_id.strip():
        raise ProfileError('daemon_identity_missing')
    return daemon_id


def engine_identity(info, profile_name=None):
    """The stable identity of the engine installation behind one info record.

    local-v1 returns Docker Engine's daemon UUID (info['ID']) exactly as before.
    Podman has no daemon: through its compat API every `docker info` call answers
    a different ID (measured 2026-12-29 on Podman 6.2.1, three calls, three
    UUIDs, plus a fourth on the raw endpoint), so under podman-v1 the raw field
    can neither key a cache nor prove the same engine, and the identity is built
    from what names the installation itself: podman:<ServerVersion>:<DockerRootDir>.
    """
    if profile_name is None:
        profile_name = os.environ.get('SBARBASE_DOCKER_PROFILE') or 'local-v1'
    if not isinstance(info, dict):
        raise ProfileError('daemon_identity_missing')
    if profile_name != 'podman-v1':
        daemon_id = info.get('ID')
        if not isinstance(daemon_id, str) or not daemon_id.strip():
            raise ProfileError('daemon_identity_missing')
        return daemon_id
    version = info.get('ServerVersion')
    root = info.get('DockerRootDir')
    if (not isinstance(version, str) or not version.strip()
            or not isinstance(root, str) or not root.strip()):
        raise ProfileError('daemon_identity_missing')
    return 'podman:' + version + ':' + root


def record_env(record, profile_name=None):
    """A container record's environment as this controller configured it.

    Under podman-v1 the compat API injects exactly one entry into Config.Env of
    every container, `container=podman` (measured 2026-12-29, section 4 of the
    compatibility table); it belongs to the engine, never to the launch
    configuration, so comparisons ignore exactly that entry and nothing else. A
    differently valued `container` entry stays and fails the comparison, which is
    the strict side. local-v1 records carry no such entry: the dict is exactly
    what the record says.
    """
    if not isinstance(record, dict):
        raise ProfileError('controller_inspection_invalid')
    config = record.get('Config')
    entries = config.get('Env') or [] if isinstance(config, dict) else None
    if not isinstance(entries, list):
        raise ProfileError('controller_inspection_invalid')
    configured = dict(entry.split('=', 1) for entry in entries if '=' in entry)
    if profile_name is None:
        profile_name = os.environ.get('SBARBASE_DOCKER_PROFILE') or 'local-v1'
    if profile_name == 'podman-v1' and configured.get('container') == 'podman':
        del configured['container']
    return configured


def controller_mounts(profile, info, expected_id):
    if not isinstance(info, dict):
        raise ProfileError('controller_inspection_invalid')
    config = info.get('Config')
    state = info.get('State')
    if not isinstance(config, dict) or not isinstance(state, dict):
        raise ProfileError('controller_inspection_invalid')
    labels = config.get('Labels')
    mounts = info.get('Mounts')
    if not isinstance(labels, dict) or not isinstance(mounts, list) or any(not isinstance(item, dict) for item in mounts):
        raise ProfileError('controller_inspection_invalid')
    if (info.get('Id') != expected_id or not isinstance(expected_id, str) or not re.fullmatch(r'[a-f0-9]{64}', expected_id)
            or not profile.project or labels.get('com.docker.compose.project') != profile.project
            or labels.get('com.docker.compose.service') != 'sbarbase'
            or state.get('Running') is not True):
        raise ProfileError('controller_identity_mismatch')
    for source, target, readonly in ((profile.data_root, profile.data_root, True),
                                     (profile.socket, DEFAULT_SOCKET, False)):
        found = [item for item in mounts if item.get('Destination') == target]
        if len(found) != 1:
            raise ProfileError('controller_mount_missing_or_ambiguous')
        mount = found[0]
        if mount.get('Type') != 'bind' or normalized_path(mount.get('Source')) != source:
            raise ProfileError('controller_mount_source_mismatch')
        if mount.get('RW') is not (not readonly):
            raise ProfileError('controller_mount_access_mismatch')


def controller_security(info, profile_name=None):
    """Refuse a controller started with an alternative security configuration."""
    if profile_name is None:
        profile_name = os.environ.get('SBARBASE_DOCKER_PROFILE') or 'local-v1'
    host = info.get('HostConfig')
    if not isinstance(host, dict) or type(host.get('Privileged')) is not bool:
        raise ProfileError('controller_security_inspection_invalid')
    if profile_name == 'podman-v1':
        # The label=disable option is what lets the controller reach the Podman
        # socket on SELinux hosts; compose.podman.yaml pins it.
        # Podman reports "oci" in HostConfig.Runtime for every container, also for
        # one started with an explicit --runtime crun (measured on Podman 6.2.1), so
        # this field cannot name the runtime here: the engine's default runtime,
        # crun or runc, is what the capability script admits under podman-v1.
        apparmor = info.get('AppArmorProfile')
        if (host.get('SecurityOpt') != ['label=disable'] or host.get('Runtime') not in ('oci', 'crun', 'runc')
                or not (apparmor in ('', 'docker-default')
                        or isinstance(apparmor, str) and apparmor.startswith('containers-default-'))):
            raise ProfileError('controller_security_profile_unvalidated')
    elif (host.get('SecurityOpt') not in (None, []) or host.get('Runtime') != 'runc'
            or info.get('AppArmorProfile') not in ('', 'docker-default')):
        raise ProfileError('controller_security_profile_unvalidated')
    if (host['Privileged'] or host.get('CapAdd') not in (None, []) or host.get('CapDrop') not in (None, [])
            or host.get('UsernsMode') not in (None, '') or host.get('NetworkMode') != 'host'
            or host.get('CgroupnsMode') != 'host'):
        raise ProfileError('controller_security_profile_unvalidated')


def controller_checkout(info, checkout):
    checkout = normalized_path(checkout, 'checkout_path_invalid')
    mounts = info.get('Mounts', [])
    found = [item for item in mounts if item.get('Destination') == checkout]
    if (len(found) != 1 or found[0].get('Type') != 'bind'
            or normalized_path(found[0].get('Source')) != checkout
            or found[0].get('RW') is not True
            or info.get('Config', {}).get('WorkingDir') != checkout):
        raise ProfileError('controller_checkout_mismatch')


def controller_id(cgroup_text=None, profile_name=None):
    text = Path('/proc/self/cgroup').read_text() if cgroup_text is None else cgroup_text
    if profile_name is None:
        profile_name = os.environ.get('SBARBASE_DOCKER_PROFILE') or 'local-v1'
    # Rootful Podman runs the controller as libpod-<id>.scope under /machine.slice.
    prefixes = 'docker/|docker-|libpod-' if profile_name == 'podman-v1' else 'docker/|docker-'
    identities = set()
    for line in text.splitlines():
        parts = line.split(':', 2)
        if len(parts) != 3:
            raise ProfileError('controller_cgroup_invalid')
        identities.update(re.findall('(?=(?:^|/)(?:' + prefixes + r')([a-f0-9]{64})(?:\.scope)?(?:/|$))', parts[2]))
    if len(identities) != 1:
        raise ProfileError('controller_identity_ambiguous')
    return identities.pop()


def docker_command(*args):
    selected = from_environment()
    endpoint = CONTROLLER_ENDPOINT if selected.container else 'unix://' + selected.socket
    return ['docker', '--host', endpoint, *args]


def docker_json(*args):
    try:
        result = subprocess.run(docker_command(*args), capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError) as error:
        raise ProfileError('docker_probe_unavailable') from error
    if result.returncode:
        raise ProfileError('docker_probe_failed')
    try:
        return json.loads(result.stdout)
    except (ValueError, TypeError) as error:
        raise ProfileError('docker_probe_invalid') from error


def capability_script():
    """Use the baked admission contract after an update, or the checkout copy."""
    module = Path(__file__).resolve()
    if module.parent == Path('/usr/local/lib/sbarbase'):
        return module.with_name('host-preflight.sh')
    return module.parent.parent / 'deploy' / 'host-preflight.sh'


def validate_capabilities(profile):
    """The host launcher and runtime use the same read-only capability checks."""
    environment = dict(os.environ, SBARBASE_DOCKER_PROFILE=profile.profile,
                       SBARBASE_DOCKER_DATA_ROOT=profile.data_root,
                       SBARBASE_DOCKER_SOCKET=profile.socket,
                       SBARBASE_CONTAINER='1' if profile.container else '',
                       DOCKER_HOST=CONTROLLER_ENDPOINT if profile.container else 'unix://' + profile.socket)
    try:
        result = subprocess.run(['/bin/sh', str(capability_script()), '--runtime'],
                                env=environment, capture_output=True, text=True, timeout=45)
    except (OSError, subprocess.SubprocessError) as error:
        raise ProfileError('host_capability_probe_unavailable') from error
    if result.returncode:
        # The shell emits its own safe diagnostic, never daemon stderr or user secrets.
        diagnostic = result.stderr.strip()
        match = re.fullmatch(r'Docker profile refused \[([a-z0-9_]+)\]: [^\n]+', diagnostic)
        if not match:
            raise ProfileError('host_capability_probe_invalid')
        raise ProfileError(match.group(1), diagnostic)
    if result.stdout.strip() != profile.profile + ' preflight passed; supported-profile acceptance unproven; production unproven':
        raise ProfileError('host_capability_probe_invalid')


def require_or_exit():
    try:
        return require_supported()
    except ProfileError as error:
        raise SystemExit(str(error)) from None


def require_supported():
    """Reject before mutation, then pin subsequent Docker calls to this endpoint."""
    selected = from_environment()
    daemon_id = validate(selected)
    os.environ['DOCKER_HOST'] = CONTROLLER_ENDPOINT if selected.container else 'unix://' + selected.socket
    return daemon_id


def validated_identity(profile=None):
    """Return the daemon identity only after validating the mounted container profile."""
    return validated_info(profile)['ID']


def validated_info(profile=None):
    """The validated daemon's info record, after the checks validated_identity is named for.

    For the callers that derive more than the daemon ID from the record (the engine
    identity of resource_policy.device), so that one validation stays one `docker info`.
    """
    profile = from_environment() if profile is None else profile
    validate_capabilities(profile)
    info = docker_json('info', '--format', '{{json .}}')
    validate_daemon(profile, info)
    if profile.container:
        identity = controller_id(profile_name=profile.profile)
        records = docker_json('inspect', identity)
        if not isinstance(records, list) or len(records) != 1:
            raise ProfileError('controller_identity_ambiguous')
        controller_mounts(profile, records[0], identity)
        controller_security(records[0], profile.profile)
        controller_checkout(records[0], os.environ.get('SBARBASE_ROOT') or str(Path.cwd()))
    if not Path(profile.data_root).is_dir():
        raise ProfileError('docker_data_root_unavailable')
    return info


def validate(profile=None):
    return validated_identity(profile)


def runtime_profile(profile, checkout):
    """Read a checkout capability declaration without importing its code.

    This marker declares compatibility; it cannot prove the runtime obeys the
    profile. The built image validator still verifies the actual daemon mounts.
    Under podman-v1 the checkout must declare PODMAN_PROFILE_VERSION; the older
    DOCKER_PROFILE_VERSION marker stays for the validator baked into the image.
    """
    target = Path(checkout) / 'lab' / 'resource_policy.py'
    try:
        tree = ast.parse(target.read_text(), filename=str(target))
    except (OSError, UnicodeError, SyntaxError, ValueError) as error:
        raise ProfileError('unsupported_runtime_profile') from error
    if profile.profile == 'podman-v1':
        marker, expected = 'PODMAN_PROFILE_VERSION', 'podman-v1'
    elif profile.data_root == DEFAULT_ROOT:
        return
    else:
        marker, expected = 'DOCKER_PROFILE_VERSION', 'local-v1'
    declarations = [statement for statement in tree.body if isinstance(statement, ast.Assign)
                    and len(statement.targets) == 1 and isinstance(statement.targets[0], ast.Name)
                    and statement.targets[0].id == marker]
    stores = [node for node in ast.walk(tree) if isinstance(node, ast.Name)
              and node.id == marker and isinstance(node.ctx, (ast.Store, ast.Del))]
    if (len(declarations) != 1 or len(stores) != 1
            or not isinstance(declarations[0].value, ast.Constant)
            or declarations[0].value.value != expected):
        raise ProfileError('unsupported_runtime_profile')


def main(argv=None):
    import sys
    arguments = sys.argv[1:] if argv is None else argv
    if arguments != ['check'] and not (len(arguments) == 2 and arguments[0] == 'runtime'):
        print('usage: docker_profile.py check | runtime <checkout>', file=sys.stderr)
        return 1
    try:
        selected = from_environment()
        if arguments[0] == 'check':
            validated_identity(selected)
        else:
            runtime_profile(selected, arguments[1])
    except (ProfileError, OSError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
