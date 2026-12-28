"""The bump tool edits the three version files together, or refuses.

Every case runs the tool on temporary copies of the real files, so the checked
out versions are never touched and the byte-for-byte claim is held to the real
formatting of package.json, release.json and the capability registry.
"""
import contextlib
import importlib.util
import io
import json
import shutil
import tempfile
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('bump_version',ROOT/'scripts'/'bump-version.py')
bump_version=importlib.util.module_from_spec(spec)
spec.loader.exec_module(bump_version)


class BumpVersionTests(unittest.TestCase):
    def setUp(self):
        directory=tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root=Path(directory.name)
        for file in bump_version.VERSION_FILES:
            target=self.root/file
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(ROOT/file,target)

    def original(self,file):
        return (ROOT/file).read_text(encoding='utf-8')

    def test_a_bump_updates_all_three_and_keeps_the_formatting(self):
        with contextlib.redirect_stdout(io.StringIO()):
            bump_version.bump(self.root,'0.13.12')
        for file in bump_version.VERSION_FILES:
            text=(self.root/file).read_text(encoding='utf-8')
            self.assertEqual(text,self.original(file).replace('"0.13.11"','"0.13.12"',1),
                             file+' must change only its version line')
            self.assertEqual(json.loads(text)['version'],'0.13.12')

    def test_a_disagreement_is_reported_and_stops_the_bump(self):
        (self.root/'release.json').write_text(
            self.original('release.json').replace('0.13.11','0.13.10'),encoding='utf-8')
        printed=io.StringIO()
        with contextlib.redirect_stdout(printed):
            agreed=bump_version.report(self.root)
            self.assertFalse(agreed)
            self.assertIn('0.13.10',printed.getvalue())
            self.assertIn('0.13.11',printed.getvalue())
        before={file:(self.root/file).read_text(encoding='utf-8') for file in bump_version.VERSION_FILES}
        with self.assertRaises(SystemExit):
            bump_version.bump(self.root,'0.13.12')
        for file,text in before.items():
            self.assertEqual((self.root/file).read_text(encoding='utf-8'),text)

    def test_bad_input_is_refused_without_writing(self):
        before={file:(self.root/file).read_text(encoding='utf-8') for file in bump_version.VERSION_FILES}
        for bad in ('0.13','one.two.three','0.13.11','0.13.10'):
            with self.assertRaises(SystemExit):
                bump_version.bump(self.root,bad)
        for file,text in before.items():
            self.assertEqual((self.root/file).read_text(encoding='utf-8'),text)

    def test_check_exits_one_on_a_disagreement_and_zero_on_agreement(self):
        (self.root/'package.json').write_text(
            self.original('package.json').replace('0.13.11','0.13.12'),encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                bump_version.main(['--check'],root=self.root)
        self.assertEqual(raised.exception.code,1)
        # Restore agreement, bump all three, and the same check passes.
        for file in bump_version.VERSION_FILES:
            (self.root/file).write_text(self.original(file),encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()):
            bump_version.bump(self.root,'0.13.12')
            with self.assertRaises(SystemExit) as raised:
                bump_version.main(['--check'],root=self.root)
        self.assertEqual(raised.exception.code,0)


if __name__=='__main__':
    unittest.main()
