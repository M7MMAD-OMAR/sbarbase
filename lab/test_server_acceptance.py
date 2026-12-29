"""Server acceptance entry point: prerequisites, refusals, and no secret leakage.

These execute the shipped shell with isolated prerequisites and preflight
doubles. Docker and systemd runtime acceptance belongs to the server gate.
"""
import os
import shutil
import sys
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parent.parent
SCRIPT=ROOT/'deploy'/'server-acceptance.sh'


class ScriptFixture:
    """Real shell entry point with isolated command and preflight doubles.

    This tests shell control flow, not Docker or server readiness.
    """
    def __init__(self, directory, preflight_status=0, admission_status=0):
        if admission_status not in (0,1):
            raise ValueError('fixture admission status must be 0 or 1')
        self.root=Path(directory)
        self.root.mkdir(parents=True,exist_ok=True)
        for name in ('deploy','lab','bin'):
            (self.root/name).mkdir()
        self.script=self.root/'deploy'/'server-acceptance.sh'
        shutil.copy2(SCRIPT,self.script)
        # This double checks admission ordering, not host capabilities.
        admission_result = (
            'printf "%s\\n" "Docker profile refused [prerequisite_missing]: Required utility docker is unavailable. Action: Install the documented Docker and Linux utility prerequisites before retrying." >&2\nexit 1\n'
            if admission_status else 'printf "%s\\n" "fixture host admission --runtime"\nexit 0\n')
        (self.root/'deploy'/'host-preflight.sh').write_text(
            '#!/bin/sh\nset -eu\n'
            '[ "$#" -eq 1 ] && [ "$1" = --runtime ] || exit 64\n'
            +admission_result)
        self.socket=self.root/'fixture-docker.sock'
        self.socket.touch()
        self.docker_calls=self.root/'docker-calls.log'
        (self.root/'deploy'/'sbarbase.service').write_text('[Unit]\n')
        (self.root/'lab'/'install_server.py').write_text(
            'import sys\nassert sys.argv[1:]==["check"]\n'
            +f'print("fixture preflight status {preflight_status}")\n'
            +f'raise SystemExit({preflight_status})\n')
        for name,source in {
            'docker':'#!/bin/sh\nprintf "%s\\n" "$*" >> "$FIXTURE_DOCKER_CALLS"\nif [ "$1" = "--host" ]; then shift 2; fi\nif [ "$1" = "info" ]; then echo linux; else echo Docker-fixture; fi\n',
            'bun':'#!/bin/sh\necho Bun-fixture\n',
        }.items():
            path=self.root/'bin'/name
            path.write_text(source)
            path.chmod(0o755)

    def run(self,*args,env=None):
        environment=dict(os.environ)
        environment['PATH']=str(self.root/'bin')+os.pathsep+environment.get('PATH','')
        environment['SBARBASE_DOCKER_SOCKET']=str(self.socket)
        environment['FIXTURE_DOCKER_CALLS']=str(self.docker_calls)
        if env:environment.update(env)
        return subprocess.run([str(self.script),'--python',sys.executable,*args],
                              capture_output=True,text=True,timeout=30,cwd=self.root,env=environment)


def run(*args,env=None):
    environment=dict(os.environ)
    if env:environment.update(env)
    return subprocess.run([str(SCRIPT),*args],capture_output=True,text=True,timeout=600,cwd=ROOT,env=environment)


class PodmanProfilePrerequisiteTests(unittest.TestCase):
    """Under podman-v1 the profile decides the prerequisites: the podman binary, the
    real Docker CLI and the podman.socket API probe. local-v1 stays as it was."""

    def podman_fixture(self,directory,install_server_fixture=None):
        fixture=ScriptFixture(directory)
        podman=fixture.root/'bin'/'podman'
        podman.write_text('#!/bin/sh\nif [ "$1" = "--version" ]; then echo "podman version 6.2.1"; fi\n')
        podman.chmod(0o755)
        return fixture

    def test_podman_v1_prerequisites_pass_and_probe_the_declared_socket(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=self.podman_fixture(directory)
            (fixture.root/'lab'/'install_server.py').write_text(
                'import os,sys\nassert sys.argv[1:]==["check"]\n'
                'print("fixture socket group "+os.environ.get("SBARBASE_DOCKER_SOCKET_GROUP",""))\n'
                'print("fixture profile "+os.environ.get("SBARBASE_DOCKER_PROFILE",""))\n'
                'raise SystemExit(0)\n')
            result=fixture.run(env={'SBARBASE_DOCKER_PROFILE':'podman-v1'})
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('ok: podman podman version 6.2.1',result.stdout)
            self.assertIn('ok: docker Docker-fixture',result.stdout)
            self.assertIn('ok: podman-v1 daemon probe linux through '+str(fixture.socket),result.stdout)
            self.assertIn('fixture socket group podman',result.stdout)
            self.assertIn('fixture profile podman-v1',result.stdout)
            calls=fixture.docker_calls.read_text().splitlines()
            self.assertIn('--version',calls)
            self.assertIn('--host unix://'+str(fixture.socket)+' info --format {{.Name}} {{.OSType}}',calls)

    def test_podman_v1_names_the_engine_and_profile_when_a_prerequisite_is_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=ScriptFixture(directory)  # no podman double in the fixture bin
            # A PATH that holds no podman anywhere, whatever the running host has:
            # the coreutils the script needs before the tool loop, nothing else.
            host=fixture.root/'host-bin';host.mkdir()
            for name in ('bash','sh','dirname','readlink','stat'):
                source=shutil.which(name)
                if source:(host/name).symlink_to(source)
            result=fixture.run(env={'SBARBASE_DOCKER_PROFILE':'podman-v1','PATH':str(host)})
            self.assertNotEqual(result.returncode,0)
            self.assertIn('podman-v1 needs the podman binary, the real Docker CLI and the socket unit podman.socket; podman is not on PATH',result.stderr)
            self.assertFalse(fixture.docker_calls.exists())

    def test_podman_v1_names_the_podman_docker_shim_as_the_wrong_cli(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=self.podman_fixture(directory)
            docker=fixture.root/'bin'/'docker'
            docker.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$FIXTURE_DOCKER_CALLS"\n'
                              'if [ "$1" = "--version" ]; then echo "podman version 6.2.1"; exit 0; fi\n'
                              'if [ "$1" = "--host" ]; then shift 2; fi\n'
                              'if [ "$1" = "info" ]; then echo linux; else echo Docker-fixture; fi\n')
            docker.chmod(0o755)
            result=fixture.run(env={'SBARBASE_DOCKER_PROFILE':'podman-v1'})
            self.assertNotEqual(result.returncode,0)
            self.assertIn('podman-v1 needs the real Docker CLI; the podman-docker shim on PATH is the wrong docker',result.stderr)
            self.assertNotIn('podman-v1 daemon probe',result.stdout)

    def test_podman_v1_refuses_an_undeclared_profile_value(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=ScriptFixture(directory)
            result=fixture.run(env={'SBARBASE_DOCKER_PROFILE':'podman-v9'})
            self.assertNotEqual(result.returncode,0)
            self.assertIn('unknown SBARBASE_DOCKER_PROFILE: podman-v9 (declared values: local-v1, podman-v1)',result.stderr)

    def test_a_declared_socket_group_must_be_a_plain_group_name(self):
        for value in ('has space','a.dot'):
            with self.subTest(value=value), tempfile.TemporaryDirectory() as directory:
                fixture=ScriptFixture(directory)
                result=fixture.run(env={'SBARBASE_DOCKER_SOCKET_GROUP':value})
                self.assertNotEqual(result.returncode,0)
                self.assertIn('SBARBASE_DOCKER_SOCKET_GROUP must be 1 to 32 letters, digits, underscores or dashes',result.stderr)

    def test_local_v1_stays_on_the_docker_prerequisites_and_daemon_probe(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=ScriptFixture(directory)
            result=fixture.run()
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('ok: docker daemon linux',result.stdout)
            self.assertNotIn('podman-v1',result.stdout)
            self.assertEqual(fixture.docker_calls.read_text().splitlines(), [
                '--version', 'info --format {{.Name}} {{.OSType}}',
                'info --format {{.OSType}}'])


class ServerAcceptanceTests(unittest.TestCase):
    def test_admitted_socket_alias_stays_bound_when_switching_installation_account(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=ScriptFixture(directory)
            alias=fixture.root/'socket-alias'
            alias.symlink_to(fixture.socket)
            shutil.copy2(ROOT/'lab'/'docker_profile.py',fixture.root/'lab'/'docker_profile.py')
            (fixture.root/'lab'/'install_server.py').write_text(
                'import os,sys,docker_profile\n'
                'assert sys.argv[1:]==["check"]\n'
                'profile=docker_profile.from_environment()\n'
                'assert profile.socket==os.environ["FIXTURE_CANONICAL_SOCKET"]\n'
                'assert os.environ["DOCKER_HOST"]=="unix://"+profile.socket\n'
                'assert os.environ["FIXTURE_ACCOUNT_SWITCH"]=="yes"\n'
                'print("fixture canonical endpoint preserved")\n')
            (fixture.root/'bin'/'id').write_text('#!/bin/sh\n[ "$1" = -u ] || exit 64\necho 0\n')
            (fixture.root/'bin'/'sudo').write_text(
                '#!/bin/sh\n[ "$1" = -u ] && [ "$2" = fixture-account ] && [ "$3" = -H ] || exit 64\n'
                'shift 3\nexport FIXTURE_ACCOUNT_SWITCH=yes\nexec "$@"\n')
            for name in ('id','sudo'):(fixture.root/'bin'/name).chmod(0o755)
            (fixture.root/'deploy'/'host-preflight.sh').write_text(
                '#!/bin/sh\nset -eu\n'
                'selected=$(readlink -e -- "$SBARBASE_DOCKER_SOCKET")\n'
                'requested=$(readlink -e -- "${DOCKER_HOST#unix://}")\n'
                '[ "$selected" = "$requested" ] || exit 1\n')
            result=fixture.run('--service-user','fixture-account','--docker-host','unix://'+str(alias),
                env={'SBARBASE_DOCKER_SOCKET':str(alias),'FIXTURE_CANONICAL_SOCKET':str(fixture.socket)})
            self.assertEqual(result.returncode,0,result.stderr)
            self.assertIn('fixture canonical endpoint preserved',result.stdout)

    def test_different_socket_refuses_before_installation_account_or_docker_calls(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=ScriptFixture(directory)
            other=fixture.root/'other-endpoint';other.touch()
            (fixture.root/'deploy'/'host-preflight.sh').write_text(
                '#!/bin/sh\nset -eu\n'
                'selected=$(readlink -e -- "$SBARBASE_DOCKER_SOCKET")\n'
                'requested=$(readlink -e -- "${DOCKER_HOST#unix://}")\n'
                '[ "$selected" = "$requested" ] || { echo "host_endpoint_mismatch" >&2; exit 1; }\n')
            result=fixture.run('--docker-host','unix://'+str(other))
            self.assertNotEqual(result.returncode,0)
            self.assertIn('host_endpoint_mismatch',result.stderr)
            self.assertFalse(fixture.docker_calls.exists())
            self.assertNotIn('fixture preflight status',result.stdout)

    def test_the_script_is_executable_and_strict(self):
        self.assertTrue(SCRIPT.exists())
        self.assertTrue(SCRIPT.stat().st_mode & stat.S_IXUSR)
        source=SCRIPT.read_text()
        self.assertIn('set -euo pipefail',source)

    def test_help_lists_usage_without_touching_the_host(self):
        result=run('--help')
        self.assertEqual(result.returncode,0)
        self.assertIn('--rehearse',result.stdout)

    def test_an_unknown_argument_is_refused(self):
        result=run('--nonsense')
        self.assertNotEqual(result.returncode,0)
        self.assertIn('unknown argument',result.stderr)

    def test_a_missing_prerequisite_names_the_tool(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture=ScriptFixture(directory,admission_status=1)
            result=fixture.run('--rehearse')
            self.assertNotEqual(result.returncode,0)
            self.assertIn('Docker profile refused [prerequisite_missing]',result.stderr)
            self.assertIn('Required utility docker is unavailable',result.stderr)
            self.assertIn('Action: Install the documented Docker and Linux utility prerequisites',result.stderr)
            self.assertIn('host admission refused before prerequisites or rehearsal effects',result.stderr)
            self.assertFalse(fixture.docker_calls.exists())
            output=result.stdout+result.stderr
            for later in ('== prerequisites','== read-only preflight','fixture preflight status',
                          '== console build','== release the supervised installation for the rehearsal'):
                self.assertNotIn(later,output)

    def test_a_world_readable_bootstrap_file_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'operator.json'
            path.write_text('{"note":"placeholder"}')
            path.chmod(0o644)
            fixture=ScriptFixture(Path(directory)/'fixture')
            result=fixture.run('--bootstrap-file',str(path))
            self.assertNotEqual(result.returncode,0)
            self.assertIn('mode 600',result.stderr)
            self.assertIn('fixture host admission --runtime',result.stdout)
            self.assertEqual(fixture.docker_calls.read_text().splitlines(), [
                '--version', 'info --format {{.Name}} {{.OSType}}',
                'info --format {{.OSType}}'])
            self.assertNotIn('placeholder',result.stdout+result.stderr)

    def test_the_acceptance_rehearsal_keeps_its_own_evidence_file(self):
        from pathlib import Path
        script=(Path(__file__).resolve().parent.parent/'deploy'/'server-acceptance.sh').read_text()
        self.assertIn('--evidence docs/evidence/server-acceptance-rehearsal.json',script)
        rehearsal=(Path(__file__).resolve().parent/'deployment_rehearsal.py').read_text()
        self.assertIn("default='docs/evidence/deployment-rehearsal.json'",rehearsal)

    def test_the_acceptance_script_never_prints_bootstrap_contents(self):
        source=SCRIPT.read_text()
        for leak in ('cat "$BOOTSTRAP"','cat "${BOOTSTRAP}"','echo "$BOOTSTRAP"','head "$BOOTSTRAP"'):
            self.assertNotIn(leak,source)
        self.assertIn('contents never printed',source)

    def test_prerequisites_reach_preflight_and_preserve_its_result(self):
        for status in (0,7):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as directory:
                fixture=ScriptFixture(directory,status)
                result=fixture.run()
                output=result.stdout+result.stderr
                self.assertIn('fixture host admission --runtime',result.stdout)
                self.assertLess(result.stdout.index('fixture host admission --runtime'),
                                result.stdout.index('ok: docker '))
                self.assertNotIn('error retrieving current directory',output)
                self.assertIn('ok: docker daemon linux',output)
                self.assertIn('ok: '+sys.executable,output)
                self.assertIn('read-only preflight',output)
                self.assertIn(f'fixture preflight status {status}',output)
                if status:
                    self.assertNotEqual(result.returncode,0)
                    self.assertIn('FAIL: preflight refused',result.stderr)
                    self.assertNotIn('Preflight passed.',output)
                else:
                    self.assertEqual(result.returncode,0,result.stderr)
                    self.assertIn('Preflight passed.',output)


class AcceptanceScriptContractTests(unittest.TestCase):
    def setUp(self):
        self.source=(Path(__file__).resolve().parent.parent/'deploy'/'server-acceptance.sh').read_text()

    def test_the_profile_selects_the_default_socket_and_is_exported(self):
        self.assertIn('local-v1) SOCKET_DEFAULT=/var/run/docker.sock',self.source)
        self.assertIn('podman-v1) SOCKET_DEFAULT=/run/podman/podman.sock',self.source)
        self.assertIn('${SBARBASE_DOCKER_SOCKET:-$SOCKET_DEFAULT}',self.source)
        # The profile and the socket group reach every step, including the
        # installation account.
        self.assertIn('export SBARBASE_DOCKER_PROFILE SBARBASE_DOCKER_SOCKET_GROUP="$SOCKET_GROUP"',self.source)
        self.assertIn('SBARBASE_DOCKER_PROFILE SBARBASE_DOCKER_SOCKET SBARBASE_DOCKER_DATA_ROOT SBARBASE_DOCKER_SOCKET_GROUP',self.source)

    def test_podman_v1_prerequisites_are_declared_before_the_daemon_probe(self):
        tools=self.source.index('TOOLS="podman docker bun git"')
        probe=self.source.index('docker --host "unix://$SBARBASE_DOCKER_SOCKET" info')
        self.assertLess(tools,probe)
        self.assertIn('podman-v1 needs the podman binary, the real Docker CLI and the socket unit podman.socket; ',self.source)
        self.assertIn('the podman-docker shim on PATH is the wrong docker',self.source)

    def test_a_failed_step_stops_the_run(self):
        self.assertIn('set -euo pipefail',self.source)
        self.assertNotIn('|| true',self.source)

    def test_the_service_account_and_paths_are_named_for_the_installer(self):
        for flag in ('--service-user','--home','--bun-dir'):
            self.assertIn(flag,self.source)
        self.assertIn('supervise_args+=(--service-user "$SERVICE_USER")',self.source)
        self.assertIn('"${supervise_args[@]}"',self.source)

    def test_an_empty_host_builds_the_console_before_the_serving_check_reads_it(self):
        # Found by the first empty-host run: the serving check ran before anything
        # had been built and failed with 503 on every page request.
        build=self.source.index('step "console build"')
        serving=self.source.index('step "console static-serving check"')
        self.assertLess(build,serving)
        section=self.source[build:serving]
        self.assertIn('bun install --frozen-lockfile',section)
        self.assertIn('lab/console_build_check.py',section)

    def test_the_first_project_step_runs_only_on_request_and_after_the_unit_is_back(self):
        self.assertIn('--first-project) FIRST_PROJECT=1',self.source)
        step=self.source.index('step "first project"')
        self.assertGreater(step,self.source.index('step "evidence"'))
        section=self.source[step:]
        self.assertIn('--first-project needs --bootstrap-file',section)
        self.assertIn('lab/first-project-check.ts "$BOOTSTRAP"',section)

    def test_the_unit_is_restored_once_not_again_by_the_exit_trap(self):
        restore=self.source.index('  restore_unit_on_exit\n  # Restored once here')
        self.assertIn('STOPPED_UNIT=0',self.source[restore:restore+200])

    def test_bun_dir_is_added_to_path_for_every_step(self):
        self.assertIn('PATH="$BUN_DIR:$PATH"',self.source)
        self.assertIn('export PATH',self.source)

    def test_a_missing_bun_under_sudo_names_the_flag_that_fixes_it(self):
        self.assertIn('sudo replaces PATH',self.source)
        self.assertIn('--bun-dir /home/$SUDO_USER/.bun/bin',self.source)

    def test_the_failure_message_does_not_promise_a_file_that_may_not_exist(self):
        self.assertIn('before it could write evidence',self.source)
        self.assertIn('[ -f docs/evidence/server-acceptance-rehearsal.json ]',self.source)

    def test_the_unit_is_released_before_the_rehearsal_and_restored_after(self):
        stop=self.source.index('unit_control stop sbarbase.service')
        rehearsal=self.source.index('lab/deployment_rehearsal.py "${rehearsal_args[@]}"')
        self.assertLess(stop,rehearsal)
        # the restore runs from a trap, and is also called explicitly afterwards
        self.assertIn('trap restore_unit_on_exit EXIT',self.source)
        self.assertIn('unit_control start sbarbase.service',self.source)
        self.assertGreater(self.source.rindex('restore_unit_on_exit'),rehearsal)
        self.assertIn('did not stop',self.source)

    def test_the_unit_is_released_whether_or_not_it_was_just_installed(self):
        release=self.source.index('step "release the supervised installation for the rehearsal"')
        self.assertIn('if [ "$(unit_state)" = "active" ] || [ "$(unit_state)" = "activating" ]',self.source)
        self.assertGreater(release,0)
        # the stop is no longer nested under --install-unit alone
        nested=[line for line in self.source.splitlines() if 'INSTALL_UNIT' in line and 'systemctl stop' in line]
        self.assertEqual(nested,[])

    def test_the_restore_function_actually_starts_the_unit(self):
        lines=self.source.splitlines()
        def block(name):
            start=next(i for i,line in enumerate(lines) if line.startswith(name))
            if lines[start].rstrip().endswith('}'):return lines[start]+'\n'
            end=next(i for i in range(start+1,len(lines)) if lines[i]=='}')
            return '\n'.join(lines[start:end+1])+'\n'
        harness=('systemctl() { echo active; return 0; }; unit_control() { systemctl "$@"; }; STOPPED_UNIT=1; '
                 'console_answers() { return 0; }; '
                 +block('unit_state()')+block('restore_unit_on_exit()')+'restore_unit_on_exit')
        result=subprocess.run(['bash','-c',harness],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('sbarbase.service active again and its console answers',result.stdout)
        # Active but silent is a failure, not a restore.
        silent=harness.replace('console_answers() { return 0; }','console_answers() { return 1; }')
        result=subprocess.run(['bash','-c',silent],capture_output=True,text=True)
        self.assertIn('its console did not answer',result.stderr)
        self.assertNotIn('ok: sbarbase.service active again',result.stdout)

    def test_every_start_of_the_unit_waits_for_the_console_to_answer(self):
        # systemd said active in the same second it started the unit; the
        # acceptance recorded that as a working installation.
        self.assertIn('lab/install_server.py wait-console --timeout "$CONSOLE_WAIT"',self.source)
        self.assertIn('--apply --timeout "$CONSOLE_WAIT"',self.source)
        lines=self.source.splitlines()
        rehearsal_restore=next(i for i,line in enumerate(lines) if 'is not active after the rehearsal' in line)
        self.assertIn('console_answers ||',lines[rehearsal_restore+1])
        first=self.source[self.source.index('step "first project"'):]
        self.assertIn('console_answers ||',first)
        self.assertNotIn('seq 1 60',first)

    def test_the_console_bound_is_validated(self):
        result=run('--console-timeout','soon')
        self.assertNotEqual(result.returncode,0)
        self.assertIn('--console-timeout must be a positive whole number',result.stderr)

    def test_a_failure_after_the_stop_still_starts_the_unit_again(self):
        self.assertIn('trap restore_unit_on_exit EXIT',self.source)
        self.assertIn('STOPPED_UNIT=1',self.source)
        self.assertIn('restore_unit_on_exit',self.source)

    def test_unit_state_reports_the_units_own_word_for_a_stopped_unit(self):
        definition=[line for line in self.source.splitlines() if line.startswith('unit_state()')][0]
        script='systemctl() { echo inactive; return 3; }; '+definition+'; printf "[%s]" "$(unit_state)"'
        result=subprocess.run(['bash','-c',script],capture_output=True,text=True)
        self.assertEqual(result.stdout,'[inactive]',result.stdout+result.stderr)

    def test_every_step_that_touches_the_installation_runs_as_its_account(self):
        for step in ('run_as_installation "$PYTHON" lab/install_server.py check',
                     'run_as_installation bun lab/console-serve-check.ts',
                     'run_as_installation "$PYTHON" lab/tls_termination_check.py',
                     'run_as_installation "$PYTHON" lab/deployment_rehearsal.py'):
            self.assertIn(step,self.source)
        # the unit install itself needs root, and only it
        self.assertIn('"$PYTHON" lab/install_server.py "${supervise_args[@]}" --apply',self.source)
        self.assertNotIn('run_as_installation "$PYTHON" lab/install_server.py "${supervise_args[@]}" --apply',self.source)

    def test_system_control_uses_sudo_when_the_run_is_not_root(self):
        self.assertIn('unit_control() {',self.source)
        self.assertIn('sudo -n systemctl "$@"',self.source)
        for call in ('unit_control stop sbarbase.service','unit_control start sbarbase.service',
                     'unit_control is-active --quiet sbarbase.service'):
            self.assertIn(call,self.source)

    def test_the_service_user_defaults_to_the_checkout_owner(self):
        self.assertIn("REPO_OWNER=\"$(stat -c '%U' \"$REPO_ROOT\")\"",self.source)
        self.assertIn('using the checkout owner',self.source)

    @unittest.skipIf(os.geteuid()==0,'this run is root, so the wrapper switches user instead')
    def test_the_wrapper_runs_the_command_directly_when_the_run_is_not_root(self):
        lines=self.source.splitlines()
        start=next(i for i,line in enumerate(lines) if line.startswith('run_as_installation()'))
        end=next(i for i in range(start+1,len(lines)) if lines[i]=='}')
        definition='\n'.join(lines[start:end+1])+'\n'
        harness=('fail() { echo "fail: $1" >&2; return 1; }; SERVICE_USER=sbarah; '
                 +definition+'run_as_installation bash -c "echo ran-as $(id -un)"')
        result=subprocess.run(['bash','-c',harness],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('ran-as '+subprocess.run(['id','-un'],capture_output=True,text=True).stdout.strip(),result.stdout)

    def test_the_docker_endpoint_is_named_and_forwarded_to_every_step(self):
        self.assertIn('--docker-host) shift;',self.source)
        self.assertIn('export DOCKER_HOST=\"$DOCKER_HOST_ARG\"',self.source)
        self.assertIn('*[[:space:]]*) fail \"--docker-host must be a single endpoint',self.source)
        # named before the steps that use it, and carried into the step account
        self.assertLess(self.source.index('export DOCKER_HOST=\"$DOCKER_HOST_ARG\"'),
                        self.source.index('install_server.py check'))
        self.assertIn('environment+=(\"DOCKER_HOST=$DOCKER_HOST\")',self.source)

    def test_the_help_documents_the_docker_endpoint(self):
        help_text=subprocess.run(['bash',str(ROOT/'deploy'/'server-acceptance.sh'),'--help'],
                                 capture_output=True,text=True)
        self.assertEqual(help_text.returncode,0,help_text.stderr)
        self.assertIn('--docker-host',help_text.stdout)

    def test_the_step_messages_say_whether_evidence_was_written(self):
        for path in ('docs/evidence/console-serve.json','docs/evidence/tls-termination.json'):
            self.assertIn(path,self.source)
        self.assertIn('before it could write evidence',self.source)


if __name__=='__main__':unittest.main()
