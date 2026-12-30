"""The mail probe's retained runtime snapshot uses a ps template both engines answer.

lab/mail-check.py carries a hyphen in its name, so the module is loaded from its
file path here. The template is pinned in behaviour and, because the probe is a
script, in source.
"""
import importlib.util
import re
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parent / 'mail-check.py'


def load():
    spec = importlib.util.spec_from_file_location('mail_check_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class RetainedSnapshotTests(unittest.TestCase):
    def test_the_snapshot_runs_the_id_template_both_engines_accept(self):
        # Measured 2026-12-29 (compatibility row 62): Podman's ps formatter refuses
        # the .Id spelling with `can't evaluate field Id in type
        # *formatter.ContainerContext`; .ID is what Docker and Podman both answer.
        module = load()
        with patch.object(module, 'docker', return_value=SimpleNamespace(stdout='db x\nstorage y\n')) as run:
            self.assertEqual(module.retained_snapshot(), 'db x\nstorage y')
        self.assertEqual(run.call_args.args[:4], ('ps', '-a', '--filter', 'label=' + module.RETAINED_LABEL))
        self.assertEqual(run.call_args.args[-2:], ('--format', '{{.Names}} {{.ID}} {{.State}}'))
        self.assertEqual(run.call_args.kwargs, {'check_result': False})

    def test_no_ps_template_keeps_the_refused_id_spelling(self):
        text = SOURCE.read_text()
        self.assertNotIn('{{.Id}}', text)
        self.assertIn('{{.ID}}', text)


if __name__ == '__main__':
    unittest.main()
