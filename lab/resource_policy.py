"""Resource tier table for the sbarbase installation.

Design source: docs/engineering/RESOURCE-POLICY.md section 3.1 ("One table, one module"),
read at commit 46d8d46 on 2026-09-21. Every value below is copied from that
table. The table is a policy, not a measurement: section 3.1 says the numbers
must be measured before they are trusted, and section 7 step 8 is the run that
would do it. Nothing here has been calibrated.

Two values the design left open, and the smallest honest choice made here:

- The design gives the maintenance class "cpus: unchanged from today" and
  "memory: unchanged from today". Those two are represented as None, which means
  this table does not override the memory and CPU values the target runtime
  already launches with. Inventing a number here would have been a preference,
  not a policy.
- The design gives maintenance "pids 128 / 64" for containers and export
  helpers. Only the container figure (128) is in the table; the repository's
  durable runtime does not launch a maintenance export helper, so a second row
  would be an unused invention. It is an open item, not a silent omission.

The Docker mapping this table assumes has been measured, and the measurement
corrects it. docs/engineering/RESOURCE-POLICY.md section 3.1.1 records the reading taken
2026-09-21, raw values in docs/evidence/resource-policy-cgroup-mapping.json:
--cpu-shares maps to the cgroup v2 cpu.weight sublinearly, so 2048 asks for
weight 174 and not 800, which makes the shares column below a request and a
relative order rather than a weight this table can promise; and --blkio-weight
does not bind at all on this host, where every request left io.weight at its
default, so the weight column isolates nothing and no claim of block IO
separation may rest on it. The memory and pids columns were observed to bind.
The flags stay as they are: they are inherited from the design's table, and
section 3.1.1 is where their effect is stated.

The class label is what a container carries in the Docker label
io.sbarbase.tier. Class names are exactly the five in the design: system,
production, experimental, operator, maintenance. A row id, not a class name, is
what a launch site passes here, because the design gives the system class three
different memory and CPU rows.

No per-environment class field exists in the runtime state yet, so an
environment's Auth and REST launch under the production row, which is the
worked example in section 3.2. Making the class configurable, and therefore
using the experimental row, is an open item.
"""
from collections import namedtuple
import json
from pathlib import Path

# Revision id for docs/engineering/RESOURCE-POLICY.md section 4.2. No evidence file records
# it yet because the evidence increment is not built.
POLICY_REVISION = 'resource-policy-2026-09-21'

Tier = namedtuple('Tier', 'label shares weight cpus memory pids')

# Class names, exactly as the design's table header names them.
CLASSES = ('system', 'production', 'experimental', 'operator', 'maintenance')

TIERS = {
    # One process per connection: 320 holds connection_budget.MAX_CONNECTIONS (200), the
    # background workers and parallel queries (max_worker_processes 8) and psql sessions. At 128 a
    # drill of eight environments with 23 connections each failed to fork new connections.
    'system.db': Tier('system', 2048, 800, 1, '1024m', 320),
    'system.storage': Tier('system', 2048, 800, .5, '512m', 128),
    'system.management-auth': Tier('system', 1024, 500, .25, '256m', 128),
    'production': Tier('production', 512, 400, .25, '256m', 128),
    # One Realtime per environment that turns it on (docs/engineering/REALTIME.md).
    'production.realtime': Tier('production', 512, 400, .25, '320m', 128),
    # One Edge Functions runtime per environment that turns it on (docs/engineering/EDGE-FUNCTIONS.md):
    # the main service and the workers it runs, each worker held to 150 MiB.
    'production.functions': Tier('production', 512, 400, .5, '384m', 256),
    'experimental': Tier('experimental', 128, 100, .25, '256m', 128),
    'operator.studio': Tier('operator', 1024, 500, .5, '512m', 128),
    # Measured idle at 111 MiB for postgres-meta v0.99.0 (and Studio at 205 MiB), 2026-09-24.
    'operator.meta': Tier('operator', 1024, 500, .25, '256m', 128),
    'maintenance': Tier('maintenance', 512, 400, None, None, 128),
}


class ResourcePolicyError(RuntimeError):
    """A launch or an inspection asked for a tier the policy cannot answer."""

    def __init__(self, reason):
        super().__init__('resource policy refused: ' + reason)
        self.reason = reason


def refusal(tier):
    """Return the policy reason a tier cannot produce flags, or None."""
    entry = TIERS.get(tier)
    if entry is None:
        return 'unknown_tier'
    if type(entry.weight) is not int or entry.weight <= 0:
        return 'missing_weight'
    if type(entry.shares) is not int or entry.shares <= 0:
        return 'missing_shares'
    return None


def container_flags(tier):
    """Return the container flags for a tier, or raise ResourcePolicyError.

    cpus and memory are None for a tier the design leaves unchanged at the
    launch site; the caller keeps the value it already passes.
    """
    reason = refusal(tier)
    if reason:
        raise ResourcePolicyError(reason)
    entry = TIERS[tier]
    return {'tier': tier, 'label': entry.label, 'shares': entry.shares, 'weight': entry.weight,
            'cpus': entry.cpus, 'memory': entry.memory, 'pids': entry.pids}


# What a start launches, row by row: the database, the shared Storage and the
# management Auth, then Auth and REST for each environment, and Realtime for each
# environment that turned it on. The installer's
# preflight and the runtime's own start check both read this, so they cannot
# state different figures for the same host again (the preflight once said
# 4352 MiB while the runtime refused below a fixed 6 GiB).
SYSTEM_ROWS = ('system.db', 'system.storage', 'system.management-auth')
# Realtime runs only for the environments that turn it on, one container each.
REALTIME_ROW = 'production.realtime'
FUNCTIONS_ROW = 'production.functions'
ENVIRONMENT_ROWS = ('production', 'production')

# The tiers whose containers run code a tenant wrote (docs/engineering/EDGE-FUNCTIONS.md) start locked
# down: no capabilities, no privilege gain, a read-only root and a non root user, with a sized tmpfs for
# the two places the runtime writes. Measured on the pinned edge-runtime (docs/evidence/functions-container-hardening-2026-10-30):
# /tmp, and the Deno cache, which lives under $HOME and so needs DENO_DIR set for a user without one.
# A tmpfs is charged to the container's memory limit and never reclaimed (memory-swap equals memory): with
# the pinned runtime, four warm functions hold about 150 MiB of anonymous memory, and one 130 MiB worker call
# on top of full tmpfs of 64m and 96m was OOM killed in 3 of 3 runs (exit 137, nothing restarts it). At 32m
# and 32m the same call survived 3 of 3 runs, peaking at 355 to 365 MiB of the 384 MiB, so the margin is thin
# and this is the most they can take. Measured 16 MiB of cache for supabase-js, zod and ms.
HARDENED_TIERS = (FUNCTIONS_ROW,)
HARDENED_CACHE_DIR = '/deno-dir'
HARDENED_TMP_SIZE = '32m'
HARDENED_CACHE_SIZE = '32m'


def hardening_flags(tier, uid=None, gid=None):
    """The docker run arguments that lock a hardened tier's container down, or () for any other tier.
    The user is the owner of the private directory the container reads (durable_runtime.functions_user):
    a mode 600 file is readable only by its owner, and a user that cannot read it sees no secrets at all."""
    if tier not in HARDENED_TIERS:
        return ()
    if any(type(value) is not int or value <= 0 for value in (uid, gid)):
        raise ResourcePolicyError('hardened_needs_unprivileged_user')
    options = 'rw,nosuid,nodev,noexec'
    return ('--user', f'{uid}:{gid}', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only',
            '--tmpfs', f'/tmp:{options},size={HARDENED_TMP_SIZE}',
            '--tmpfs', f'{HARDENED_CACHE_DIR}:{options},size={HARDENED_CACHE_SIZE},mode=0700,uid={uid},gid={gid}')


START_RESERVE_MIB = 2560


def memory_mib(value):
    """A tier's '1024m' style memory limit in MiB."""
    units = {'k': 1 / 1024, 'm': 1, 'g': 1024}
    return int(float(value[:-1]) * units[value[-1].lower()])


def start_placement(environments, realtime=0, functions=0):
    """(MiB, CPUs) of the containers a start runs for this many environments, `realtime` of them with
    Realtime and `functions` of them with Edge Functions."""
    rows = [TIERS[tier] for tier in SYSTEM_ROWS] + [TIERS[tier] for tier in ENVIRONMENT_ROWS] * environments
    rows += [TIERS[REALTIME_ROW]] * realtime + [TIERS[FUNCTIONS_ROW]] * functions
    return sum(memory_mib(row.memory) for row in rows), round(sum(row.cpus for row in rows), 2)


RECOVERY_TARGET_OWNER = 'recovery-target'


def retained_limits(items):
    """(MiB, CPUs) of retained containers at their own limits, from `docker inspect` records.

    None when any of them has no finite memory or CPU limit, so a caller never
    sums an unbounded container as if it were small.
    """
    memory = [(item.get('HostConfig') or {}).get('Memory') or 0 for item in items]
    nano = [(item.get('HostConfig') or {}).get('NanoCpus') or 0 for item in items]
    if any(value <= 0 for value in memory + nano):
        return None
    return sum(memory) // 1024**2, round(sum(nano) / 1e9, 2)


def recovery_target_prefix(state):
    """The current recovery target's container prefix, or None when none is recorded."""
    record = Path(state) / 'recovery-target.json'
    if not record.exists():
        return None
    prefix = json.loads(record.read_text()).get('prefix')
    return prefix if isinstance(prefix, str) and prefix else None


def started_recovery_target_prefix(state):
    """The current recovery target's prefix when the next start runs it, else None.

    lab/installation_runtime.py starts the target beside the source only on an
    installation that moved an environment (cutover-operation.json recorded);
    without it only the source starts, and the source start refuses a running
    target. A restored target that was never cut over is therefore not part of
    the next start's placement.
    """
    if not (Path(state) / 'cutover-operation.json').exists():
        return None
    return recovery_target_prefix(state)


def recovery_target_items(state, docker):
    """`docker inspect` records of the current recovery target's containers, running or stopped.

    The one listing the preflight and the runtime's restart check both read. A
    moved installation starts these beside the source placement under the
    combined admission, so the next start runs them too. Historical targets, and
    a target on an installation that has not moved, are not counted: the next
    start does not run them. Without a started target this makes no Docker call.
    """
    prefix = started_recovery_target_prefix(state)
    if prefix is None:
        return []
    names = docker('ps', '-a', '--filter', 'label=io.sbarbase.owner=' + RECOVERY_TARGET_OWNER,
                   '--format', '{{.Names}}').stdout.split()
    return [json.loads(docker('inspect', name).stdout)[0] for name in names if name.startswith(prefix + '-')]


def restart_placement(source, target_items=()):
    """(MiB, CPUs) the next start runs: the source placement plus the current
    recovery target's containers at their own limits.

    `source` is (MiB, CPUs) of the source placement: the policy rows for the
    runtime's checks, the retained containers for the preflight. The target part
    is computed here for both, so on an installation that moved an environment
    the two figures count the same containers. Raises ResourcePolicyError when a
    target container has no finite limit.
    """
    if not target_items:
        return source
    target = retained_limits(target_items)
    if target is None:
        raise ResourcePolicyError('unbounded_recovery_target')
    return source[0] + target[0], round(source[1] + target[1], 2)


def restart_fits(placement_mib, cpus, available_bytes, in_use_bytes, host_cpus):
    """True when a start of this placement would pass the start checks.

    A start is checked while the placement is stopped, so the memory it will see
    is roughly what is available now plus what the running containers use. The
    CPU rule is the one the combined admission and the preflight apply.
    """
    from combined_admission import cpu_headroom_refused
    if available_bytes + in_use_bytes < (placement_mib + START_RESERVE_MIB) * 1024**2:
        return False
    return not cpu_headroom_refused(cpus, host_cpus)


def known_label(value):
    """True when a container's io.sbarbase.tier label names a class in the table."""
    return value in CLASSES


# Block IO separation. The weight column above was measured not to bind on this
# host (docs/evidence/resource-policy-cgroup-mapping.json), so the mechanism that
# separates block IO is the per device limit, which the kernel honours through
# io.max. One row per tier id, in the order the daemon takes the flags: read
# bandwidth, write bandwidth, read IOPS, write IOPS. The order follows the table
# above, so system sits above production and production above experimental.
IO_LIMITS = {
    'system.db': ('256mb', '128mb', 6000, 3000),
    'system.storage': ('256mb', '256mb', 6000, 4000),
    'system.management-auth': ('64mb', '64mb', 2000, 2000),
    'production': ('64mb', '32mb', 2000, 1000),
    'production.realtime': ('64mb', '32mb', 2000, 1000),
    'production.functions': ('64mb', '32mb', 2000, 1000),
    'experimental': ('16mb', '8mb', 500, 250),
    'operator.studio': ('64mb', '32mb', 2000, 1000),
    'operator.meta': ('32mb', '16mb', 1000, 500),
    'maintenance': ('128mb', '64mb', 3000, 1500),
}

IO_FLAG_NAMES = ('--device-read-bps', '--device-write-bps',
                 '--device-read-iops', '--device-write-iops')

# Where the installation's volumes live, so the device is read from the host
# rather than written down here.
DOCKER_PROFILE_VERSION = 'local-v1'
# The podman-v1 marker the runtime validator reads from this checkout (lab/docker_profile.py).
PODMAN_PROFILE_VERSION = 'podman-v1'
VOLUME_ROOT = '/var/lib/docker'
_device = {}


def volume_root():
    """The host directory this engine stores the installation's named volumes under.

    io_device resolves the block device behind it. local-v1 keeps Docker Engine's
    data root, exactly the path above. Podman has no /var/lib/docker: its named
    volumes live under <graph root>/volumes (measured 2026-12-29 on Podman 6.2.1:
    /var/lib/containers/storage/volumes/<name>/_data), and the podman-v1 profile's
    data root is that graph root.
    """
    import docker_profile
    try:
        profile = docker_profile.from_environment()
    except docker_profile.ProfileError as error:
        raise ResourcePolicyError(error.reason) from error
    if profile.profile == 'podman-v1':
        return profile.data_root.rstrip('/') + '/volumes'
    return VOLUME_ROOT


def _findmnt(target):
    import subprocess
    result = subprocess.run(['findmnt', '-no', 'SOURCE', '--target', target],
                            capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ''


def io_device(path=None, runner=None):
    """The one block device this installation's volumes are written to, or None.

    The device differs per machine, and a request naming a device the daemon
    cannot find is rejected before the container starts, so it is resolved from
    the host. A btrfs subvolume mount reports its source as /dev/x[/subvol], and
    the device is the part before the bracket. None means it could not be
    resolved to exactly one existing block device, and the caller refuses rather
    than launching a container with no block IO separation.
    """
    run = runner or _findmnt
    probe = Path(volume_root() if path is None else path)
    if not probe.is_dir():
        return None
    source = run(str(probe))
    device = source.split('[')[0].strip() if source else ''
    if not device.startswith('/dev/') or not known_block_device(device):
        # A name the kernel invented for the root device, such as /dev/root, has no
        # node or sysfs entry of its own, notably inside a container. The device
        # numbers still lead to the real disk through /sys/dev/block.
        device = device_by_numbers(numbers(str(probe)) if runner is None else '')
        if device is None:
            return None
    disk = whole_disk(device)
    return disk if known_block_device(disk) else None


def _numbers(target):
    import subprocess
    result = subprocess.run(['findmnt', '-no', 'MAJ:MIN', '--target', target],
                            capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ''


numbers = _numbers


def device_by_numbers(value, sysfs=Path('/sys/dev/block')):
    """/dev/<name> for a MAJ:MIN pair the kernel lists, or None."""
    import os
    import re
    if not re.fullmatch(r'\d+:\d+', value or '') or value.startswith('0:'):
        # Major 0 is an anonymous device (btrfs subvolume, overlay): no disk to limit.
        return None
    entry = sysfs / value
    if not entry.exists():
        return None
    return '/dev/' + Path(os.path.realpath(entry)).name


def known_block_device(device, sysfs=Path('/sys/class/block')):
    """A device node this process can see, or one the kernel lists in sysfs.

    The control plane may run in a container that has the Docker socket but not
    the host's /dev. sysfs still lists the host's block devices there, and the
    daemon, which resolves the device on the host, rejects a name it cannot find
    before any container starts.
    """
    import os
    return Path(device).exists() or (sysfs / Path(os.path.realpath(device)).name).exists()


def whole_disk(device, sysfs=Path('/sys/class/block')):
    """The disk a partition belongs to, or the device itself when it is not a partition.

    The kernel's io.max takes whole disks only: a limit written for a partition
    such as /dev/vda3 fails with "no such device" and Docker refuses to start the
    container (exit 125). The first empty-VM install hit exactly that, because a
    typical server mounts / from a partition, while the development host mounts
    it from a device-mapper volume, which is a whole device. sysfs marks a
    partition with a `partition` file and places it under its disk.
    """
    import os
    entry = sysfs / Path(os.path.realpath(device)).name
    if not (entry / 'partition').exists():
        return device
    return '/dev/' + Path(os.path.realpath(entry)).parent.name


def device():
    """Resolve a device only after configured profiles prove their daemon and root."""
    import docker_profile
    try:
        profile = docker_profile.from_environment()
        # The cache key carries the profile's stable engine identity, never the raw
        # daemon ID: under podman-v1 the compat API answers a different ID on every
        # call (measured 2026-12-29), so the raw field would never hit the cache. The
        # identity is read from the one info record the validation fetched, so a
        # resolution costs one `docker info` under both profiles.
        identity = docker_profile.engine_identity(
            docker_profile.validated_info(profile), profile.profile)
    except docker_profile.ProfileError as error:
        raise ResourcePolicyError(error.reason) from error
    key = (profile.data_root, identity)
    if key not in _device:
        _device[key] = io_device(profile.data_root)
    return _device[key]


def io_flags(tier, target=None):
    """The block IO flags for a tier on a resolved device, or raise.

    Raises for an unknown tier and for a device that could not be resolved, so a
    launch path refuses before it creates anything.
    """
    limits = IO_LIMITS.get(tier)
    if limits is None:
        raise ResourcePolicyError('unknown_tier')
    resolved = target or device()
    if resolved is None:
        raise ResourcePolicyError('io_device_unavailable')
    flags = []
    for name, value in zip(IO_FLAG_NAMES, limits):
        flags += [name, resolved + ':' + str(value)]
    return flags


def labels(tier):
    """The placement flags for a container another module launches at its own limits.

    The recovery targets are created by their own scripts, which pass their own
    memory and CPU values, so the row supplies only what they cannot know: the
    class label and the two relative weights. A counted container without the
    label is refused by lab/combined_admission.py, so every owner labelled site
    has to carry it.
    """
    entry = TIERS.get(tier)
    if entry is None:
        raise ResourcePolicyError('unknown_tier')
    return ['--label', 'io.sbarbase.tier=' + entry.label,
            '--cpu-shares', str(entry.shares), '--blkio-weight', str(entry.weight)] + io_flags(tier)
