"""Server preflight and installation driver for sbarbase.

Commands:
  check   read-only preflight; prints findings and exits non-zero on blockers
  plan    print the exact steps install would run, without running them
  install perform the steps below, stopping at the first failure
  smoke   verify a running installation (console, management Auth, environments)
  wait-console  wait, bounded, until the supervised console answers over loopback

Rules:
- Never print or accept secrets in arguments. The operator identity is supplied
  through a private 0600 JSON file read on stdin.
- Never modify retained containers or volumes; adopt them explicitly instead.
- Every mutating command holds the installation operation lock.
"""
import argparse
import datetime
import fcntl
import json
import os
import shutil
import stat
import subprocess
import sys
import time
from pathlib import Path

import console_build_check
import runtime_files
import pinned_images_check
import docker_profile
import image_identity
import private_directories
ROOT=Path(__file__).resolve().parent.parent
STATE=ROOT/'.lab'/'upstream'
PRIVATE=ROOT/'.secrets'/'upstream'
# The full retained split placement (source plus recovery target). It is the
# requirement only when the daemon cannot be asked what the next start runs.
PLANNED_MIB=5888
RESERVE_MIB=2560  # resource_policy.START_RESERVE_MIB, which the runtime's start check uses
PLANNED_CPUS=5.75
MIN_FREE_BYTES=12*1024**3
LOCKS=('distro-image.lock.json','images.lock.json','storage-image.lock.json','studio-image.lock.json','realtime-image.lock.json','functions-image.lock.json')


def run(command,*,check=True,stdin=None,env=None,cwd=None):
    return subprocess.run(command,input=stdin,text=True,capture_output=True,check=check,timeout=600,env=env,cwd=cwd)


def docker(*args,**kwargs):
    return run(docker_profile.docker_command(*args),**kwargs)


def pinned_images():
    """Every pinned component with a pullable 'repository@sha256:...' reference."""
    references=[]
    for lock in LOCKS:
        entry=json.loads((ROOT/'lab'/lock).read_text())
        if not isinstance(entry,dict) or not entry:
            raise image_identity.IdentityError('Invalid image lock '+lock)
        entries={'default':entry} if 'id' in entry else entry
        for key,value in entries.items():
            label=lock+':'+key
            try:reference=image_identity.reference(value)
            except image_identity.IdentityError as error:
                raise image_identity.IdentityError('Invalid image lock '+label+': '+str(error)) from error
            references.append((label,value['id'],reference))
    return references


# Ubuntu 24.04 ships 3.12 and Debian 13 ships 3.13; PEP 701 f-strings need 3.12.
PYTHON_FLOOR=(3,12)


def versions():
    findings=[]
    if sys.platform!='linux':findings.append(('blocker','Host must be Linux'))
    if not shutil.which('docker'):findings.append(('blocker','docker CLI not found'))
    if not shutil.which('bun'):findings.append(('blocker','bun not found (package manager and console build)'))
    python=Path('/usr/bin/python3')
    if not python.exists():findings.append(('blocker','/usr/bin/python3 not found'))
    else:
        result=run([str(python),'-c','import sys;print("%d.%d"%sys.version_info[:2])'])
        found=result.stdout.strip()
        if tuple(int(part) for part in found.split('.'))<PYTHON_FLOOR:
            findings.append(('blocker','/usr/bin/python3 must be %d.%d or newer, found %s'%(*PYTHON_FLOOR,found)))
        elif run([str(python),'-c','import cryptography'],check=False).returncode!=0:
            findings.append(('blocker','/usr/bin/python3 cannot import cryptography; install python3-cryptography '
                             '(recovery bundles and off-site backups need it)'))
    return findings


def resolved_endpoint():
    """The effective CLI endpoint, including explicit context precedence."""
    context=os.environ.get('DOCKER_CONTEXT')
    if not context and os.environ.get('DOCKER_HOST'):
        return os.environ['DOCKER_HOST']
    args=['context','inspect']
    if context:args.append(context)
    result=docker(*args,'--format','{{.Endpoints.docker.Host}}',check=False)
    return result.stdout.strip() or 'the docker context endpoint (unresolved)'


def daemon():
    findings=[]
    try:docker_profile.from_environment()
    except docker_profile.ProfileError as error:return [('blocker',str(error))]
    result=docker('info','--format','{{json .}}',check=False)
    if result.returncode:
        endpoint=resolved_endpoint()
        findings.append(('blocker',f'Docker daemon unreachable from this process (tried {endpoint}); a system service must reach the socket its docker context resolves to'))
        return findings
    try:
        info=json.loads(result.stdout)
        if not isinstance(info,dict):raise ValueError('invalid daemon information')
    except (ValueError,TypeError):
        return [('blocker','Docker daemon information invalid; profile and inventory were not inspected')]
    if info.get('OSType')!='linux':findings.append(('blocker','Native Linux containers required'))
    try:docker_profile.require_supported()
    except docker_profile.ProfileError as error:
        findings.append(('blocker',str(error)))
    return findings


def images():
    findings=[]
    try:pins=pinned_images()
    except (image_identity.IdentityError,OSError,ValueError) as error:
        return [('blocker','Invalid pinned image inputs: '+str(error))]
    for label,digest,reference in pins:
        try:result=docker('image','inspect',reference,check=False)
        except (OSError,subprocess.SubprocessError) as error:
            findings.append(('blocker','Pinned image '+label+' inspection failed: '+str(error)))
            continue
        if result.returncode:
            if image_identity.is_missing(reference,result.stdout,result.stderr):
                findings.append(('action','Pinned image '+label+' is not local; install will pull '+reference+'; '+result.stderr.strip()))
            else:
                findings.append(('blocker',str(image_identity.inspection_failure(reference,result.stdout,result.stderr))))
        else:
            try:image_identity.resolved_id(reference,image_identity.record(result.stdout))
            except image_identity.IdentityError as error:
                findings.append(('blocker','Pinned image '+label+' did not verify: '+str(error)))
    return findings


def combined_stage_measured_mib():
    """Measured cost of the already-running source stage, when it has been sampled.

    The combined admission measures the host while the source stage is up, so the
    preflight must add what that stage actually uses or it understates the
    requirement and the start dies halfway with containers already created.
    """
    record=ROOT/'docs'/'evidence'/'source-stage-footprint.json'
    try:
        value=json.loads(record.read_text()).get('total_mib')
    except Exception:
        return None
    return value if isinstance(value,int) and value>0 else None


def fresh_placement():
    """(MiB, CPUs) of the containers a start creates when none are retained."""
    import resource_policy
    return resource_policy.start_placement(0)


def parked(item,published):
    """True for a container of an environment that is not published: a start does not run it."""
    import re
    found=re.fullmatch(r'sbarbase-durable-(e_[a-f0-9]{24})-(?:auth|rest|realtime|functions|studio|meta)',str(item.get('Name') or '').lstrip('/'))
    return bool(found) and found.group(1) not in published


def planned_placement(inspect=None,targets=None,published=None):
    """(MiB, CPUs, origin) of what the next start runs, derived from the placement.

    Retained source containers are counted at their own limits, the way the
    combined admission counts them; with none retained, the fresh rows. The
    current recovery target's containers are added by
    resource_policy.restart_placement from resource_policy.recovery_target_items,
    the same computation the runtime's restart check uses, so on an installation
    that moved an environment both count the target, and on one that has not
    moved (the next start does not run the target) neither does. A container without a finite
    limit falls back to the full split placement, the conservative figure.
    """
    import resource_policy
    if inspect is None:
        def inspect():
            names=docker('ps','-a','--filter','label=io.sbarbase.owner=durable-upstream','--format','{{.Names}}',check=False).stdout.split()
            return [json.loads(docker('inspect',name).stdout)[0] for name in names]
    if targets is None:
        def targets():return resource_policy.recovery_target_items(STATE,docker)
    unbounded=(PLANNED_MIB,PLANNED_CPUS,'full split placement (a retained container has no finite limit)')
    items=inspect()
    # A start resumes only the published environments (durable_runtime.resume_published_environments). A deleted
    # environment is unpublished by its quarantine and its containers stay stopped, so they are not counted.
    if published is None:
        try:published=set(runtime_files.read_endpoints(STATE,strict=True))
        except Exception:published=None
    if published is not None:
        items=[item for item in items if not parked(item,published)]
    if items:
        source=resource_policy.retained_limits(items)
        if source is None:return unbounded
        origin=f'retained placement of {len(items)} containers'
    else:
        source=fresh_placement();origin='fresh placement'
    target_items=targets()
    try:memory,cpus=resource_policy.restart_placement(source,target_items)
    except resource_policy.ResourcePolicyError:return unbounded
    if target_items:origin+=f' plus {len(target_items)} recovery target containers'
    return memory,cpus,origin


def headroom_requirement(moved,measured,placement_mib=PLANNED_MIB,origin='placement'):
    """The headroom a start needs, with its composition stated."""
    needed=placement_mib+RESERVE_MIB
    composition=f'{placement_mib} MiB {origin} + {RESERVE_MIB} MiB reserve'
    if moved and measured:
        needed+=measured
        composition+=f' + {measured} MiB measured for the running source stage'
    return needed,composition


def capacity(reachable=True):
    findings=[]
    memory=int(next(line.split()[1] for line in Path('/proc/meminfo').read_text().splitlines() if line.startswith('MemAvailable:')))
    cpus=os.cpu_count() or 0
    moved=(STATE/'cutover-operation.json').exists()
    measured=combined_stage_measured_mib()
    if moved and not measured:
        findings.append(('warning','Combined headroom cannot be stated precisely yet: no source-stage footprint measurement exists, so the requirement is the placement and reserve only'))
    if reachable:
        placement_mib,placement_cpus,origin=planned_placement()
    else:
        placement_mib,placement_cpus,origin=PLANNED_MIB,PLANNED_CPUS,'full split placement (daemon unreachable)'
    needed,composition=headroom_requirement(moved,measured,placement_mib,origin)
    # Containers a planned upgrade restart left running already hold memory the host no longer
    # counts as available, and the placement counts them again: what they use now is added back.
    record=kept_record()[0] if reachable else None
    # The previous console process a handover leaves serving (lab/handover.py) holds memory its exit
    # returns: this stage runs beside it, and the start from stopped it measures against has none.
    import kept_runtime
    console_credit=kept_runtime.admission_credit_mib()
    if console_credit:
        memory+=console_credit*1024
        composition+=f'; {console_credit} MiB held by the console process a handover leaves serving counted as available'
    if record is not None:
        credit=kept_credit_mib(record)
        memory+=credit*1024
        composition+=f'; {credit} MiB held by the containers a planned upgrade restart left running counted as available'
    if memory/1024<needed:
        findings.append(('blocker',f'Host headroom insufficient: {memory//1024} MiB available, plan needs {needed} MiB ({composition})'))
    from combined_admission import cpu_headroom_refused,cores_needed,CPU_OVERCOMMIT,HOST_CPU_RESERVE
    if cpu_headroom_refused(placement_cpus,cpus):
        findings.append(('blocker',f'CPU count insufficient: {cpus} available, plan needs {cores_needed(placement_cpus)} ({placement_cpus} CPUs of container ceilings at {CPU_OVERCOMMIT}x overcommit + {HOST_CPU_RESERVE} core kept for the host)'))
    usage=shutil.disk_usage('/')
    if usage.free<MIN_FREE_BYTES:
        findings.append(('blocker',f'Disk free {usage.free//1024**3} GiB below the {MIN_FREE_BYTES//1024**3} GiB minimum'))
    return findings


def target_findings(target_names,state,current_prefix):
    """Only the current target is a blocker; other retained targets are history."""
    findings=[]
    prefixes=sorted({name.split('-db')[0] for name in target_names if name.endswith('-db')})
    for prefix in prefixes:
        pinned=(state/'targets'/prefix/'hba-generation.json').exists()
        pending=(state/'targets'/prefix/'hba-operation.json').exists()
        if prefix==current_prefix:
            if pending:findings.append(('blocker','Current recovery target '+prefix+' has a pending HBA operation: reconcile it before install'))
            elif not pinned:findings.append(('blocker','Current recovery target '+prefix+' has no generation pin: adopt it with lab/adopt-retained.py target'))
            else:findings.append(('action','Current recovery target '+prefix+' carries a generation pin'))
        elif pending:
            findings.append(('blocker','Historical recovery target '+prefix+' has a pending HBA operation: reconcile it explicitly'))
        elif not pinned:
            findings.append(('info','Historical recovery target '+prefix+' has no generation pin; the runtime does not start it'))
    return findings


def current_prefix():
    import resource_policy
    return resource_policy.recovery_target_prefix(STATE)


def kept_record():
    """(record, reason) of the containers a planned upgrade restart left running (lab/kept_runtime.py)."""
    import kept_runtime
    return kept_runtime.current(STATE, grace=kept_runtime.LATER_GRACE)


def kept_credit_mib(record):
    import kept_runtime
    return kept_runtime.credit_mib(record['containers'])


def never_started(name):
    """True when Docker created the container but never ran it."""
    result=docker('inspect','--format','{{.State.StartedAt}}',name,check=False)
    return result.returncode==0 and result.stdout.strip().startswith('0001-01-01')


def state():
    findings=[]
    ignored=run(['git','check-ignore','-q',str(runtime_files.runtime_secret_path_for_tool(PRIVATE))],cwd=ROOT,check=False)
    if ignored.returncode:
        findings.append(('blocker','.secrets/upstream must be git-ignored before credentials are written'))
    containers=docker('ps','-a','--filter','label=io.sbarbase.owner=durable-upstream','--format','{{.Names}}',check=False).stdout.split()
    targets=docker('ps','-a','--filter','label=io.sbarbase.owner=recovery-target','--format','{{.Names}}',check=False).stdout.split()
    running=docker('ps','--filter','label=io.sbarbase.owner=durable-upstream','-q',check=False).stdout.strip()
    if running:
        # A planned upgrade restart leaves them for the next start to adopt (lab/kept_runtime.py).
        if kept_record()[0] is None:
            findings.append(('blocker','Owned containers are already running; stop or supervise them instead of installing'))
        else:
            findings.append(('action','Owned containers a planned upgrade restart left running are adopted by this start'))
    for name in ('hba-operation.json','worker-effect.json'):
        if (STATE/name).exists():findings.append(('blocker','Pending authority state '+name+' requires reconciliation before install'))
    if containers or targets:
        findings.append(('action',f'Retained installation detected ({len(containers)} source, {len(targets)} target containers)'))
        if not (STATE/'hba-generation.json').exists():
            if containers and not targets and all(never_started(name) for name in containers):
                # An interrupted first install, not a retained source: Docker created
                # the containers but none ever ran, so no database was initialized.
                findings.append(('blocker','An interrupted first install left containers that never started ('+', '.join(sorted(containers))+'); '
                                 'no database was initialized, so remove them and their volumes with docker rm and docker volume rm, then install again. '
                                 'Do not adopt them'))
            else:
                findings.append(('blocker','Retained source has no generation pin: adopt it with lab/adopt-retained.py source'))
        findings.extend(target_findings(targets,STATE,current_prefix()))
    else:
        findings.append(('action','No installation containers: this is a fresh install'))
    return findings


def preflight():
    daemon_findings=daemon()
    reachable=not any(kind=='blocker' for kind,detail in daemon_findings)
    if not reachable:
        # Saying "will pull" or "fresh install" from a process that cannot see the
        # daemon would be a guess dressed as a finding.
        unknown=[('info','Pinned images were not inspected and installation containers were not enumerated: '
                         'Docker daemon or profile validation failed from this process')]
        return versions()+daemon_findings+unknown+capacity(reachable=False)
    return versions()+daemon_findings+images()+capacity()+state()


def report(checks,title='Preflight'):
    blockers=[detail for kind,detail in checks if kind=='blocker']
    for kind,detail in checks:
        print(f'{kind:>8}  {detail}')
    print(f'{title}: {len(blockers)} blocker(s), {len([1 for kind,_ in checks if kind=="action"])} action(s)')
    return not blockers


def operation_lock():
    """One installation mutation at a time; a held lock is a clean refusal."""
    import run
    run.private_dir(STATE)
    handle=(STATE/'operation.lock').open('a')
    try:fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close();raise SystemExit('Another installation operation holds the operation lock')
    return handle


def bootstrap_payload(path):
    """Refuse anything but the operator's own private 0600 regular file."""
    metadata=os.lstat(path)
    if not stat.S_ISREG(metadata.st_mode):raise SystemExit('Bootstrap file must be a regular file')
    if metadata.st_uid!=os.getuid():raise SystemExit('Bootstrap file must be owned by the running user')
    if stat.S_IMODE(metadata.st_mode)!=0o600:raise SystemExit('Bootstrap file must be mode 0600')
    return Path(path).read_text()


def npm_install():
    run(['bun','install','--frozen-lockfile'],cwd=ROOT)


# The distro PostgreSQL image is about 1.7 GB. The first empty-VM rehearsal on a
# slower link hit the generic 600 second command timeout halfway through it, and
# the pull printed nothing while it ran. Pulls get their own budget, retries, and
# Docker's own progress lines on the terminal. A later rehearsal on a link of about
# 1 MB/s lost the Storage pull twice in a row to a dropped connection, so the
# retries now wait a little longer each time instead of following at once.
PULL_TIMEOUT=3600
PULL_BACKOFF=(15,45,90)
PULL_ATTEMPTS=len(PULL_BACKOFF)+1


def pull_image(label,reference,position,runner=subprocess.run,sleep=time.sleep):
    """Pull one pinned image with progress shown, or stop the install naming it."""
    for attempt in range(1,PULL_ATTEMPTS+1):
        print(f'pulling {position} {label} (attempt {attempt} of {PULL_ATTEMPTS}; the first install downloads several GB)',flush=True)
        try:
            if runner(['docker','pull',reference],text=True,timeout=PULL_TIMEOUT,check=False).returncode==0:return
        except subprocess.TimeoutExpired:
            print(f'pull of {label} exceeded {PULL_TIMEOUT} s',flush=True)
        if attempt<PULL_ATTEMPTS:
            wait=PULL_BACKOFF[attempt-1]
            print(f'pull of {label} failed; trying again in {wait} s (layers already downloaded are kept)',flush=True)
            sleep(wait)
    raise SystemExit('Pinned image pull failed for '+label+'; check the network, then run the install again (pulled images are kept)')


def ensure_images():
    """Pull every pinned image that is not local, by digest, then verify each one."""
    try:docker_profile.require_supported()
    except docker_profile.ProfileError as error:raise SystemExit(str(error)) from error
    pins=pinned_images()
    missing=[]
    for label,digest,reference in pins:
        result=docker('image','inspect',reference,check=False)
        if result.returncode:
            if image_identity.is_missing(reference,result.stdout,result.stderr):missing.append((label,reference))
            else:raise image_identity.inspection_failure(reference,result.stdout,result.stderr)
        else:image_identity.resolved_id(reference,image_identity.record(result.stdout))
    for number,(label,reference) in enumerate(missing,1):
        pull_image(label,reference,f'{number}/{len(missing)}')
    for label,digest,reference in pins:
        record,error=pinned_images_check.inspect_image(reference)
        ok,detail=pinned_images_check.evaluate(reference,record)
        if not ok:raise SystemExit('Pinned image '+label+' did not verify: '+(error or detail))


def install(bootstrap_file):
    checks=preflight()
    if not report(checks):raise SystemExit('Preflight failed; nothing was installed')
    lock=operation_lock()
    try:
        private_directories.prepare(ROOT)
        print('step 1/5  state and secret directories prepared')
        ensure_images()
        print('step 2/5  pinned images present and verified')
        npm_install()
        run(['bun','run','build:ui'],cwd=ROOT)
        problems,_=console_build_check.verify()
        if problems:raise SystemExit('Console build produced an unusable page: '+'; '.join(problems))
        print('step 3/5  console built and verified')
    finally:
        # Released before the owned runtime starts: the runtime takes the
        # operation lock itself and holds it for its lifetime, so an installer
        # that kept it would refuse its own runtime. The lock serialises the
        # mutations above; the runtime start is serialised by the runtime.
        lock.close()
    result=run(['/usr/bin/python3','lab/installation_runtime.py','up'],cwd=ROOT,check=False,env={**os.environ})
    if result.returncode:raise SystemExit('Runtime startup failed: '+result.stderr.strip())
    print('step 4/5  owned runtime started')
    if bootstrap_file is not None:
        payload=bootstrap_payload(bootstrap_file)
        boot=run(['/usr/bin/python3','lab/bootstrap.py','--stdin'],cwd=ROOT,check=False,stdin=payload)
        if boot.returncode:raise SystemExit('Operator bootstrap failed: '+boot.stderr.strip())
        print('step 5/5  operator identity bootstrapped')
    else:
        print('step 5/5  operator bootstrap skipped; run: /usr/bin/python3 lab/bootstrap.py')
    print('Installation ready. Supervise it with deploy/sbarbase.service or the foreground supervisor')
    print('(bun lab/upstream-server.ts starts the console API beside the owned runtime).')
    print('Smoke test (console running): /usr/bin/python3 lab/install_server.py smoke')


def console_status():
    """Live console check: a missing or dead server.json is a failure."""
    server=STATE/'server.json'
    if not server.exists():return False,'server.json missing (console not started)'
    try:pid=json.loads(server.read_text()).get('pid')
    except (OSError,ValueError):return False,'server.json unreadable'
    if not isinstance(pid,int) or pid<=0:return False,'server.json has no usable pid'
    try:os.kill(pid,0)
    except ProcessLookupError:return False,f'console pid {pid} is not running'
    except PermissionError:return True,f'console pid {pid} exists (owned by another user)'
    return True,f'console pid {pid} running'


# systemd reports a Type=simple unit active the moment dev.py is executed, while
# the console answers only once the owned runtime and the API are up, which on a
# restart with retained containers can take minutes. The unit sets no
# TimeoutStartSec, so this bound is the acceptance's own.
CONSOLE_WAIT_SECONDS=300
CONSOLE_POLL_SECONDS=2


def console_answer(state=STATE,opener=None,timeout=5):
    """(answered, detail) for one probe of the supervised console over loopback.

    Answered means: server.json names a live pid, the supervisor's own record
    owns that pid (a crashed earlier run can leave a stale server.json), and an
    HTTP request to the recorded loopback address gets a response below 500.
    """
    import urllib.error
    import urllib.parse
    import urllib.request
    try:server=json.loads((state/'server.json').read_text())
    except FileNotFoundError:return False,'server.json not written yet'
    except (OSError,ValueError):return False,'server.json unreadable'
    try:supervisor=json.loads((state/'supervisor.json').read_text())
    except FileNotFoundError:return False,'supervisor.json not written yet'
    except (OSError,ValueError):return False,'supervisor.json unreadable'
    pid=server.get('pid') if isinstance(server,dict) else None
    url=server.get('url') if isinstance(server,dict) else None
    if not isinstance(pid,int) or pid<=0 or not isinstance(url,str):
        return False,'server.json has no usable pid and url'
    if not isinstance(supervisor,dict) or supervisor.get('serverPid')!=pid:
        return False,f'server.json names pid {pid}, which the supervisor does not own (a stale record)'
    parsed=urllib.parse.urlparse(url)
    if parsed.scheme!='http' or parsed.hostname not in ('127.0.0.1','localhost'):
        return False,'server.json does not name a loopback http address'
    try:os.kill(pid,0)
    except ProcessLookupError:return False,f'console pid {pid} is not running'
    except PermissionError:pass
    # A proxy variable in the environment must not carry a loopback probe away.
    opener=opener or urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url.rstrip('/')+'/',timeout=timeout) as response:code=response.status
    except urllib.error.HTTPError as error:
        code=error.code
        error.close()
    except (urllib.error.URLError,OSError) as error:
        return False,f'console at {url} did not answer ({getattr(error,"reason",error)})'
    if code>=500:return False,f'console at {url} answered HTTP {code}'
    return True,f'console at {url} answered HTTP {code}'


def unit_active_state():
    """systemd's own word for the unit, or 'unknown' when systemctl cannot say."""
    try:return run(['systemctl','is-active','sbarbase.service'],check=False).stdout.strip() or 'unknown'
    except (OSError,subprocess.SubprocessError):return 'unknown'


def wait_for_console(timeout=CONSOLE_WAIT_SECONDS,*,probe=console_answer,unit_state=None,
                     clock=time.monotonic,sleep=time.sleep,interval=CONSOLE_POLL_SECONDS):
    """Wait until the console answers, at most `timeout` seconds.

    Returns (answered, detail). A unit that systemd reports as failed ends the
    wait at once; otherwise the last observation is stated with the timeout.
    """
    deadline=clock()+timeout
    while True:
        answered,detail=probe()
        if answered:return True,detail
        if unit_state is not None and unit_state()=='failed':
            return False,'sbarbase.service failed before the console answered (last: '+detail+'); inspect journalctl -u sbarbase.service'
        if clock()>=deadline:
            return False,(f'the console did not answer within {timeout} s (last: {detail}); '
                          'inspect journalctl -u sbarbase.service')
        sleep(interval)


def smoke():
    import urllib.request
    checks=[]
    routes={}
    if runtime_files.management_present(STATE):
        routes['management-auth']=runtime_files.read_management(STATE).get('auth')
    else:
        routes['management-auth']=None
    for environment,endpoints in runtime_files.read_endpoints(STATE,strict=True).items():
        routes[environment+':auth']=endpoints.get('auth')
        routes[environment+':rest']=endpoints.get('rest')
    for name,base in routes.items():
        if not base:checks.append((name,'missing endpoint'));continue
        url=base+('/health' if name.endswith('auth') else '/')
        try:
            with urllib.request.urlopen(url,timeout=5) as response:code=response.status
        except Exception as error:code=str(error)
        checks.append((name,code))
    alive,detail=console_status()
    for name,value in checks:print(f'{name:>22}  {value}')
    print(f'{">":>22}  console: {detail}')
    endpoints_ok=all(value==200 for _,value in checks)
    return endpoints_ok and alive


SERVICE_UNIT=ROOT/'deploy'/'sbarbase.service'
SERVICE_UNIT_PATH=Path('/etc/systemd/system/sbarbase.service')
# Host admission precedes the guard and every mutating startup step.
HOST_ADMISSION_LINE='ExecStartPre=/bin/sh /opt/sbarbase/deploy/host-preflight.sh --runtime'
# The upgrade guard (lab/upgrade_guard.py) follows host admission. Its line has relative
# paths only, so rendering never changes it, and a rendered unit must still carry it.
GUARD_LINE=("ExecStartPre=/bin/sh -c 'if [ -f .lab/upgrades/guard.py ]; then exec /usr/bin/python3 .lab/upgrades/guard.py; fi; "
            "exec /usr/bin/python3 lab/upgrade_guard.py'")
# Second, before the preflight: stops an owned runtime a killed supervisor left running
# (lab/leftover_runtime.py). Relative too, and skipped by a checkout without that file, since
# the installed unit outlives a way back to an older version.
LEFTOVER_LINE=("ExecStartPre=/bin/sh -c 'if [ -f lab/leftover_runtime.py ]; then "
               "exec /usr/bin/python3 lab/leftover_runtime.py; fi'")
UNIT_ANCHORS=('WorkingDirectory=/opt/sbarbase','User=sbarbase','Group=sbarbase',
              'Environment=HOME=/home/sbarbase','ExecStart=/usr/bin/python3 /opt/sbarbase/lab/dev.py',
              'ExecStartPre=/usr/bin/python3 /opt/sbarbase/lab/install_server.py check',
              'ReadWritePaths=/opt/sbarbase','Documentation=file:/opt/sbarbase/docs/guides/server-deployment.md',
              HOST_ADMISSION_LINE,GUARD_LINE,LEFTOVER_LINE,'Environment=SBARBASE_GUARDED=1','StartLimitIntervalSec=0')
# The engine wiring the shipped unit carries for the Docker daemon. podman-v1
# replaces exactly these lines, so they anchor the podman rendering the way the
# path literals above anchor the local-v1 one.
DOCKER_REQUIRES_LINE='Requires=docker.service'
DOCKER_AFTER_LINE='After=docker.service network-online.target'
DOCKER_ACCESS_COMMENT=('# The supervisor needs Docker access; keep it out of the docker group only if an\n'
                       '# equivalent socket permission already applies to this user.')
PODMAN_SOCKET_UNIT='podman.socket'
PODMAN_ACCESS_COMMENT=('# The supervisor reaches the Podman API socket only as a member of the group the\n'
                       '# podman.socket drop-in names with SocketGroup=; the installer never edits the\n'
                       '# socket unit, so the drop-in and the group membership stay operator steps.')
PODMAN_ENGINE_ANCHORS=(DOCKER_REQUIRES_LINE,DOCKER_AFTER_LINE,DOCKER_ACCESS_COMMENT,'SupplementaryGroups=docker')
PODMAN_SOCKET_DROPIN='/etc/systemd/system/podman.socket.d/sbarbase.conf'
# One declared group on both sides of the socket handoff: the unit's
# SupplementaryGroups= line and the podman.socket drop-in name the same group.
SOCKET_GROUP_INPUT='SBARBASE_DOCKER_SOCKET_GROUP'


def validate_service_identity(user,home,bun_dir):
    """Reject anything that could inject a directive into the unit or a path we cannot reason about."""
    import re as _re
    if not _re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*',str(user)):
        raise SystemExit('--service-user must be a plain account name, not '+repr(user))
    for label,value in (('--home',home),('--bun-dir',bun_dir)):
        text=str(value)
        if not text.startswith('/'):
            raise SystemExit(label+' must be an absolute path, not '+repr(text))
        if any(character in text for character in ('\n','\r','\t',' ','%','\\','"',"'")):
            raise SystemExit(label+' must not contain whitespace, quotes, percent or backslash: '+repr(text))
    return True


def validated_socket_group(value):
    """A group name written into a root-owned unit: letters, digits, underscore, dash."""
    import re as _re
    if not _re.fullmatch(r'[A-Za-z0-9_-]{1,32}',str(value)):
        raise SystemExit(SOCKET_GROUP_INPUT+' must be 1 to 32 letters, digits, underscores or dashes, not '+repr(value))
    return str(value)


def socket_group_for(profile,env=None):
    """The declared socket group, one input for the unit line and the socket drop-in.

    Default docker under local-v1 (the shipped line) and podman under podman-v1
    (the group the podman.socket drop-in hands the socket to). A declared value is
    validated the same way under both profiles.
    """
    env=os.environ if env is None else env
    declared=env.get(SOCKET_GROUP_INPUT) or ''
    if declared:return validated_socket_group(declared)
    return 'podman' if profile.profile=='podman-v1' else 'docker'


def podman_socket_guidance(service_user,socket_group):
    """The exact operator steps; the installer changes neither the socket unit nor groups."""
    return ('The installer does not change the podman.socket unit or group membership. As root, '
            'install this drop-in, then reload, restart the socket and add the service user to the group:\n'
            +PODMAN_SOCKET_DROPIN+'\n'
            '[Socket]\n'
            'DirectoryMode=0755\n'
            'SocketGroup='+socket_group+'\n'
            '  sudo systemctl daemon-reload\n'
            '  sudo systemctl restart podman.socket\n'
            '  sudo usermod -aG '+socket_group+' '+service_user)


def podman_socket_prerequisites(profile,service_user,socket_group,
                                unit_state=None,group_lookup=None,user_primary_group=None,socket_status=None):
    """Read-only podman-v1 socket handoff checks, run before anything is installed.

    Rootful Podman keeps its socket directory at 0700 and the socket at 0660
    root:root until an operator installs a drop-in for podman.socket, so the
    rendered unit could never reach the socket without those steps. The defaults
    are real (systemctl, the group and account database, stat); tests inject
    fakes. Every refusal names the missing prerequisite and prints the drop-in
    and the exact commands, because the socket unit itself stays an operator step.
    """
    import grp as _grp
    import pwd as _pwd
    unit_state=unit_state or (lambda:run(['systemctl','is-active',PODMAN_SOCKET_UNIT],check=False).stdout.strip())
    group_lookup=group_lookup or _grp.getgrnam
    user_primary_group=user_primary_group or (lambda user:_pwd.getpwnam(user).pw_gid)
    socket_status=socket_status or (lambda path:os.stat(path))
    socket=Path(profile.socket)
    guidance=podman_socket_guidance(service_user,socket_group)
    state=unit_state()
    if state!='active':
        raise SystemExit('podman-v1 needs the '+PODMAN_SOCKET_UNIT+' unit active; systemctl is-active says "'
                         +state+'", so the supervisor could not reach the Podman API socket\n'+guidance)
    try:group=group_lookup(socket_group)
    except KeyError:
        raise SystemExit(SOCKET_GROUP_INPUT+' names no existing group: '+socket_group+'; create it first, '
                         'for example  sudo groupadd '+socket_group+'\n'+guidance)
    try:primary=user_primary_group(service_user)
    except KeyError:primary=None
    if primary!=group.gr_gid and service_user not in group.gr_mem:
        raise SystemExit('The service user '+service_user+' is not a member of the socket group '+socket_group+'; '
                         'SupplementaryGroups only grants a group the account already belongs to\n'+guidance)
    try:directory=socket_status(socket.parent)
    except OSError as error:
        raise SystemExit('The socket directory '+str(socket.parent)+' cannot be inspected: '+str(error)+'\n'+guidance)
    if not directory.st_mode & 0o0010:
        raise SystemExit('The socket directory '+str(socket.parent)+' is not searchable by the group (mode '
                         +stat.filemode(directory.st_mode)+'), so a member of '+socket_group+' cannot reach the socket\n'
                         +guidance)
    try:live=socket_status(socket)
    except OSError as error:
        raise SystemExit('The declared socket '+str(socket)+' cannot be inspected: '+str(error)+'\n'+guidance)
    if live.st_gid!=group.gr_gid:
        raise SystemExit('The socket '+str(socket)+' is owned by group id '+str(live.st_gid)+', not by '+socket_group
                         +' (id '+str(group.gr_gid)+'); the drop-in hands it to the group at the next socket restart\n'
                         +guidance)
    return True


def rendered_unit(root,home,user,bun_dir,text=None,profile=None,socket_group=None):
    """Rewrite the shipped unit for an installation. Refuses if its shape changed.

    The shipped file carries a server layout such as /opt/sbarbase. A deployment
    elsewhere must not be hand-edited, so the substitution is explicit and the
    anchors are checked first: a unit whose directives moved is not rewritten
    blindly. The engine lines follow the profile: under local-v1 the rendering is
    byte for byte what it always was, and under podman-v1 the Docker daemon wiring
    is replaced with the podman.socket wiring and the declared socket group.
    """
    selected=docker_profile.from_environment() if profile is None else profile
    source=text if text is not None else SERVICE_UNIT.read_text()
    if not bun_dir:raise SystemExit('Bun directory is required: the service needs bun on PATH')
    validate_service_identity(user,home,bun_dir)
    for anchor in UNIT_ANCHORS:
        if anchor not in source:raise SystemExit('Shipped unit no longer contains '+repr(anchor)+'; refusing to render it blindly')
    if selected.profile=='podman-v1':
        for anchor in PODMAN_ENGINE_ANCHORS:
            if anchor not in source:
                raise SystemExit('Shipped unit no longer contains '+repr(anchor)+', which podman-v1 replaces; refusing to render it blindly')
        if socket_group is None:socket_group=socket_group_for(selected)
        else:socket_group=validated_socket_group(socket_group)
    rendered=(source
        .replace('Documentation=file:/opt/sbarbase/','Documentation=file:'+str(root)+'/')
        .replace('WorkingDirectory=/opt/sbarbase','WorkingDirectory='+str(root))
        .replace('User=sbarbase','User='+user)
        .replace('Group=sbarbase','Group='+user)
        .replace('Environment=HOME=/home/sbarbase','Environment=HOME='+str(home))
        .replace(':/home/sbarbase/.bun/bin',':'+str(bun_dir))
        .replace('ExecStartPre=/usr/bin/python3 /opt/sbarbase/','ExecStartPre=/usr/bin/python3 '+str(root)+'/')
        .replace(HOST_ADMISSION_LINE,'ExecStartPre=/bin/sh '+str(root)+'/deploy/host-preflight.sh --runtime')
        .replace('ExecStart=/usr/bin/python3 /opt/sbarbase/','ExecStart=/usr/bin/python3 '+str(root)+'/')
        # Only the checkout is granted write access: a ReadWritePaths entry for a
        # directory that does not exist makes systemd fail the unit with
        # 226/NAMESPACE, and the installation keeps every secret under
        # <checkout>/.secrets/upstream.
        .replace('ReadWritePaths=/opt/sbarbase','ReadWritePaths='+str(root)))
    if selected.profile=='podman-v1':
        rendered=(rendered
            .replace(DOCKER_REQUIRES_LINE,'Requires='+PODMAN_SOCKET_UNIT)
            .replace(DOCKER_AFTER_LINE,'After='+PODMAN_SOCKET_UNIT+' network-online.target')
            .replace(DOCKER_ACCESS_COMMENT+'\nSupplementaryGroups=docker',
                     PODMAN_ACCESS_COMMENT+'\nSupplementaryGroups='+socket_group))
    # The shipped layout IS /opt/sbarbase, so the check is the values the unit must
    # carry, not the absence of that literal: a unit rendered for the shipped
    # layout is a legitimate deployment, and a moved directive still refuses.
    expected=('WorkingDirectory='+str(root),'User='+user,'Group='+user,
              'Environment=HOME='+str(home),
              'ExecStart=/usr/bin/python3 '+str(root)+'/lab/dev.py',
              'ExecStartPre=/usr/bin/python3 '+str(root)+'/lab/install_server.py check',
              'ExecStartPre=/bin/sh '+str(root)+'/deploy/host-preflight.sh --runtime',
              'ReadWritePaths='+str(root),
              'Documentation=file:'+str(root)+'/docs/guides/server-deployment.md',
              ':'+str(bun_dir),GUARD_LINE,LEFTOVER_LINE,'Environment=SBARBASE_GUARDED=1')
    if selected.profile=='podman-v1':
        expected=expected+('Requires='+PODMAN_SOCKET_UNIT,'After='+PODMAN_SOCKET_UNIT+' network-online.target',
                           'SupplementaryGroups='+socket_group,PODMAN_ACCESS_COMMENT)
    for wanted in expected:
        if wanted not in rendered:
            raise SystemExit('Rendered unit does not carry '+repr(wanted)+'; refusing it')
    if selected.profile=='podman-v1':
        # The replacement is literal, so a Docker wiring line that escaped it while every
        # expectation above passes (drifted or mixed source) must refuse. When the declared
        # group itself is docker, the surviving directive line IS the expectation and only
        # the comment guard can fire.
        leftovers=[DOCKER_ACCESS_COMMENT]
        if socket_group!='docker':leftovers.append('SupplementaryGroups=docker')
        for leftover in leftovers:
            if leftover in rendered:
                raise SystemExit('Rendered unit still carries '+repr(leftover)+' under podman-v1; refusing it')
    # Read-only capability admission must be the first startup command, including restarts.
    admission='ExecStartPre=/bin/sh '+str(root)+'/deploy/host-preflight.sh --runtime'
    startup=[line for line in rendered.splitlines() if line.startswith('ExecStartPre=')]
    if not startup or startup[0]!=admission:
        raise SystemExit('Rendered unit must run host admission first; refusing it')
    # The guard counts compatible starts before the installation inventory preflight.
    preflight=rendered.index('ExecStartPre=/usr/bin/python3 '+str(root)+'/lab/install_server.py check')
    if rendered.index(GUARD_LINE)>preflight:
        raise SystemExit('Rendered unit runs the preflight before the upgrade guard; refusing it')
    # Then the leftover stop, after the guard (which may move the checkout, and whose way back
    # needs no runtime) and before the preflight, which refuses on running owned containers.
    if not rendered.index(GUARD_LINE)<rendered.index(LEFTOVER_LINE)<preflight:
        raise SystemExit('Rendered unit does not stop a leftover runtime between the upgrade guard and the preflight; refusing it')
    return rendered


def account_exists(user):
    """A unit naming a missing account installs cleanly and never starts."""
    import pwd
    try:pwd.getpwnam(user);return True
    except KeyError:return False


def unit_commands(rendered_path):
    """The exact commands an operator runs to install and start the unit."""
    return ['sudo install -m 0644 '+str(rendered_path)+' '+str(SERVICE_UNIT_PATH),
            'sudo systemctl daemon-reload',
            'sudo systemctl enable --now sbarbase.service',
            'systemctl is-active sbarbase.service']


def supervise(apply=False,service_user='sbarbase',home=None,bun_dir=None,evidence_path=None,
              console_timeout=CONSOLE_WAIT_SECONDS,waiter=None,defer_start=False):
    """Render, verify and optionally install the supervisor unit.

    With defer_start the unit is installed and enabled but not started: on an empty host the
    pinned images and the installation do not exist yet, so a started unit would only fail
    and restart until the installation that follows (the acceptance's rehearsal) creates
    them. Whoever installs next starts the unit and waits for its console.
    """
    # Gate even render/verify: those steps create installation files.
    docker_profile.require_supported()
    profile=docker_profile.from_environment()
    socket_group=socket_group_for(profile)
    home=home or Path('/home')/service_user
    if bun_dir is None:
        found=shutil.which('bun')
        if not found:
            raise SystemExit('bun is not on PATH: pass --bun-dir with the directory holding it '
                             '(a service does not inherit your shell PATH)')
        bun_dir=str(Path(found).parent)
    if profile.profile=='podman-v1':
        # Before anything: the Podman socket handoff is an operator prerequisite this
        # installer only checks (read-only) and prints the way back for. It never
        # edits the socket unit and never changes group membership. The account is
        # validated first: the guidance prints its name inside an operator command.
        validate_service_identity(service_user,home,bun_dir)
        podman_socket_prerequisites(profile,service_user,socket_group)
    rendered=rendered_unit(ROOT,home,service_user,bun_dir,profile=profile,socket_group=socket_group)
    temporary=ROOT/'.lab'/'rendered-sbarbase.service'
    temporary.parent.mkdir(parents=True,exist_ok=True)
    temporary.write_text(rendered)
    account='present' if account_exists(service_user) else 'missing'
    if apply and account=='missing':
        raise SystemExit('Service account '+service_user+' does not exist on this host; create it first '
                         'or pass --service-user with an account that exists, plus --home and --bun-dir')
    if account=='missing':
        print('note: service account '+service_user+' does not exist on this host; the unit will not start until it does')
    verify=run(['systemd-analyze','verify',str(temporary)],check=False)
    verified=verify.returncode==0
    root_user=os.geteuid()==0
    applied=False
    console=None
    if apply:
        if not root_user:raise SystemExit('Installing the unit requires root (run with sudo)')
        if not verified:raise SystemExit('Rendered unit did not verify; refusing to install it')
        for command in (['install','-m','0644',str(temporary),str(SERVICE_UNIT_PATH)],
                        ['systemctl','daemon-reload'],
                        ['systemctl','enable',*([] if defer_start else ['--now']),'sbarbase.service']):
            if run(command,check=False).returncode:
                raise SystemExit('Unit installation step failed: '+' '.join(command))
        if defer_start:
            console='deferred: the unit is enabled and starts once the installation exists'
        else:
            if run(['systemctl','is-active','sbarbase.service'],check=False).stdout.strip()!='active':
                raise SystemExit('The unit was installed but did not become active; inspect systemctl status sbarbase.service')
            # systemd says active as soon as dev.py is executed; the unit is recorded
            # as applied only once the console it supervises answers.
            answered,console=(waiter or wait_for_console)(console_timeout,unit_state=unit_active_state)
            if not answered:
                print(console)
                raise SystemExit('The unit is active but its console never answered: '+console)
        print(console)
        applied=True
    evidence={'scope':('Supervisor unit: the shipped unit is rendered for this installation (paths, service user and Bun '
                       'directory), verified with systemd-analyze, and the exact install commands are recorded. With '
                       '--apply and root the unit is installed, reloaded, enabled and started, and the run fails unless it '
                       'becomes active and its console then answers over loopback within the stated bound. Not a '
                       'substitute for the server acceptance run, which requires the unit to be installed.'),
              'installation_root':str(ROOT),'service_user':service_user,'home':str(home),'bun_dir':bun_dir,
              'rendered':rendered,'rendered_path':str(temporary),
              'verify':'passed' if verified else ('failed: '+(verify.stderr or verify.stdout).strip()),
              'running_as_root':root_user,'applied':applied,'start_deferred':applied and defer_start,'console':console,'service_account':account,
              'profile':profile.profile,'socket_group':socket_group,'install_commands':unit_commands(temporary),
              'run_at':datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
              'passed':bool(verified) and (not apply or applied)}
    out=Path(evidence_path) if evidence_path else ROOT/'docs'/'evidence'/'supervisor-unit.json'
    out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(json.dumps(evidence,indent=1)+'\n')
    print('rendered unit verified' if verified else 'rendered unit FAILED verification')
    print('evidence:',out)
    if applied:print('unit installed and enabled; not started yet' if defer_start else 'unit installed and started')
    else:print('dry run: install it with  sudo /usr/bin/python3 lab/install_server.py supervise --apply')
    return evidence['passed']


def main():
    parser=argparse.ArgumentParser(description='sbarbase server preflight and installation')
    parser.add_argument('command',choices=('check','plan','install','images','smoke','supervise','wait-console'))
    parser.add_argument('--bootstrap-file',help='private 0600 JSON with email, password and organization; write it with lab/operator_file.py')
    parser.add_argument('--apply',action='store_true',help='supervise: install, enable and start the unit (requires root)')
    parser.add_argument('--service-user',default='sbarbase',help='supervise: the account the service runs as')
    parser.add_argument('--home',help='supervise: the service account home directory')
    parser.add_argument('--bun-dir',help='supervise: directory holding the bun binary')
    parser.add_argument('--defer-start',action='store_true',dest='defer_start',
                        help='supervise --apply: install and enable the unit without starting it (an empty host, before the installation exists)')
    parser.add_argument('--timeout',type=int,default=CONSOLE_WAIT_SECONDS,
                        help='supervise --apply and wait-console: seconds to wait for the console to answer')
    args=parser.parse_args()
    if args.timeout<=0:raise SystemExit('--timeout must be a positive number of seconds')
    if args.command=='wait-console':
        answered,detail=wait_for_console(args.timeout,unit_state=unit_active_state)
        print(detail if answered else 'console not answering: '+detail)
        raise SystemExit(0 if answered else 1)
    if args.command=='supervise':
        raise SystemExit(0 if supervise(args.apply,args.service_user,args.home,args.bun_dir,console_timeout=args.timeout,defer_start=args.defer_start) else 1)
    if args.command=='check':
        raise SystemExit(0 if report(preflight()) else 1)
    if args.command=='plan':
        print('1. preflight (docker, bun, /usr/bin/python3 3.12+ with cryptography, pinned images, headroom, disk, state)')
        print('2. take the installation operation lock')
        print('3. create the private secret directory (0700)')
        print('4. pull each pinned image by its repository@digest reference when it is not local')
        print('5. bun install --frozen-lockfile (validate dependencies on every installation)')
        print('6. bun run build:ui')
        print('7. /usr/bin/python3 lab/installation_runtime.py up')
        print('8. /usr/bin/python3 lab/bootstrap.py --stdin  (from the private 0600 JSON file)')
        print('9. supervise: /usr/bin/python3 lab/install_server.py supervise --apply  (root: renders, verifies, enables, starts)')
        return
    if args.command=='install':
        install(args.bootstrap_file);return
    if args.command=='images':
        if not report(daemon(),title='Docker profile'):raise SystemExit('Docker validation failed; no images were pulled')
        ensure_images();print('pinned images present and verified');return
    raise SystemExit(0 if smoke() else 1)


if __name__=='__main__':main()
