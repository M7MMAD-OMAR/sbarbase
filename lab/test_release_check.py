"""The release check script: its step list, its flags, and its failure behavior.

Every case stubs `bun` on a temporary PATH entry, so the suites never run here:
these tests hold the script's own contract, not the suites it drives.
"""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
SCRIPT=ROOT/'scripts'/'release-check.sh'
INSTALLER=ROOT/'scripts'/'install-git-hooks.sh'


def stub_bun(directory,exit_code):
    """A bun that answers every call with one exit code, so no real step runs."""
    stub=directory/'bun'
    stub.write_text('#!/bin/sh\nexit %d\n' % exit_code)
    stub.chmod(0o755)


def run_check(*flags,stub_path=None):
    environment=os.environ.copy()
    if stub_path is not None:
        environment['PATH']=str(stub_path)+os.pathsep+environment['PATH']
    return subprocess.run(['sh',str(SCRIPT),*flags],env=environment,cwd=ROOT,
                          capture_output=True,text=True,timeout=120)


class ReleaseCheckTests(unittest.TestCase):
    def test_list_prints_the_steps_and_exits_zero(self):
        done=run_check('--list')
        self.assertEqual(done.returncode,0,done.stderr)
        for step in ('bun install --frozen-lockfile','bun run typecheck:ui','bun run typecheck:control',
                     'bun run build:ui','bun test','(cd website && bun run build)','unittest discover'):
            self.assertIn(step,done.stdout)

    def test_quick_is_accepted_and_reaches_the_first_step(self):
        with tempfile.TemporaryDirectory() as directory:
            stub_bun(Path(directory),1)
            done=run_check('--quick',stub_path=directory)
        # Exit 1 is a failing step, exit 2 is a refused flag: --quick must parse.
        self.assertEqual(done.returncode,1)
        self.assertIn('==> root dependencies',done.stdout)
        self.assertNotIn('usage',done.stdout+done.stderr)

    def test_an_unknown_flag_is_refused_with_usage(self):
        done=run_check('--no-such-flag')
        self.assertEqual(done.returncode,2)
        self.assertIn('usage',done.stderr)
        self.assertIn('--no-such-flag',done.stderr)

    def test_a_failing_step_exits_nonzero_and_names_the_way_back(self):
        with tempfile.TemporaryDirectory() as directory:
            stub_bun(Path(directory),1)
            done=run_check(stub_path=directory)
        self.assertNotEqual(done.returncode,0)
        self.assertIn('Step failed: root dependencies',done.stderr)
        self.assertIn('Run that step alone: bun install --frozen-lockfile',done.stderr)


class HooksInstallerTests(unittest.TestCase):
    def test_the_installer_configures_its_own_checkout_wherever_it_is_run_from(self):
        # A copy of the checkout layout, so the real repository's config is never touched.
        with tempfile.TemporaryDirectory() as directory:
            checkout=Path(directory)/'checkout'
            (checkout/'scripts').mkdir(parents=True)
            (checkout/'.githooks').mkdir()
            (checkout/'.githooks'/'pre-push').write_text('#!/bin/sh\nexit 0\n')
            shutil.copy(INSTALLER,checkout/'scripts'/'install-git-hooks.sh')
            caller=Path(directory)/'caller'
            caller.mkdir()
            for repository in (checkout,caller):
                subprocess.run(['git','init','-q',str(repository)],check=True)
            done=subprocess.run(['sh',str(checkout/'scripts'/'install-git-hooks.sh')],cwd=caller,
                                capture_output=True,text=True,timeout=60)
            self.assertEqual(done.returncode,0,done.stderr)
            set_to=subprocess.run(['git','-C',str(checkout),'config','core.hooksPath'],capture_output=True,text=True)
            self.assertEqual(set_to.stdout.strip(),'.githooks')
            # The directory the installer was run from is not configured.
            self.assertEqual(subprocess.run(['git','-C',str(caller),'config','core.hooksPath'],
                                           capture_output=True,text=True).returncode,1)
            self.assertTrue(os.access(checkout/'.githooks'/'pre-push',os.X_OK))


if __name__=='__main__':
    unittest.main()
