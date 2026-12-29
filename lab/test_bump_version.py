"""The bump tool edits the three version files together, or refuses.

Every case runs the tool on temporary copies of the real files, so the checked
out versions are never touched and the byte-for-byte claim is held to the real
formatting of package.json, release.json and the capability registry. The
versions come from the checked out package.json, so the cases stay right after
a real bump instead of pinning the release they were written against.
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

MAJOR,MINOR,PATCH=(int(part) for part in
                   json.loads((ROOT/'package.json').read_text(encoding='utf-8'))['version'].split('.'))
# One patch above what the files carry: always newer.
NEXT=f'{MAJOR}.{MINOR}.{PATCH+1}'
# One minor above with patch 0: always a different, valid version, whatever the
# checked out release is.
OTHER=f'{MAJOR}.{MINOR+1}.0'
# One patch below, or the same version when the patch is 0: never newer.
NOT_NEWER=f'{MAJOR}.{MINOR}.{max(PATCH-1,0)}'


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
            bump_version.bump(self.root,NEXT)
        for file in bump_version.VERSION_FILES:
            text=(self.root/file).read_text(encoding='utf-8')
            carried=json.loads(self.original(file))['version']
            self.assertEqual(text,self.original(file).replace(f'"{carried}"',f'"{NEXT}"',1),
                             file+' must change only its version line')
            self.assertEqual(json.loads(text)['version'],NEXT)

    def test_a_disagreement_is_reported_and_stops_the_bump(self):
        carried=json.loads(self.original('release.json'))['version']
        (self.root/'release.json').write_text(
            self.original('release.json').replace(f'"{carried}"',f'"{OTHER}"',1),encoding='utf-8')
        printed=io.StringIO()
        with contextlib.redirect_stdout(printed):
            agreed=bump_version.report(self.root)
            self.assertFalse(agreed)
            self.assertIn(OTHER,printed.getvalue())
            self.assertIn(carried,printed.getvalue())
        before={file:(self.root/file).read_text(encoding='utf-8') for file in bump_version.VERSION_FILES}
        with self.assertRaises(SystemExit):
            bump_version.bump(self.root,NEXT)
        for file,text in before.items():
            self.assertEqual((self.root/file).read_text(encoding='utf-8'),text)

    def test_bad_input_is_refused_without_writing(self):
        before={file:(self.root/file).read_text(encoding='utf-8') for file in bump_version.VERSION_FILES}
        for bad in ('0.13','one.two.three',f'{MAJOR}.{MINOR}.{PATCH}',NOT_NEWER):
            with self.assertRaises(SystemExit):
                bump_version.bump(self.root,bad)
        for file,text in before.items():
            self.assertEqual((self.root/file).read_text(encoding='utf-8'),text)

    def test_a_bad_count_in_a_later_file_writes_nothing(self):
        # package.json and release.json are fine and come first; the registry comes
        # last and carries its version twice, so the whole bump must stop unwritten.
        carried=json.loads(self.original('deploy/capabilities/registry.json'))['version']
        registry=self.root/'deploy/capabilities/registry.json'
        registry.write_text(self.original('deploy/capabilities/registry.json')
                            +f'  "version": "{carried}",\n',encoding='utf-8')
        before={file:(self.root/file).read_text(encoding='utf-8') for file in bump_version.VERSION_FILES}
        with self.assertRaises(SystemExit):
            bump_version.bump(self.root,NEXT)
        for file,text in before.items():
            self.assertEqual((self.root/file).read_text(encoding='utf-8'),text)

    def test_check_exits_one_on_a_disagreement_and_zero_on_agreement(self):
        carried=json.loads(self.original('package.json'))['version']
        (self.root/'package.json').write_text(
            self.original('package.json').replace(f'"{carried}"',f'"{OTHER}"',1),encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                bump_version.main(['--check'],root=self.root)
        self.assertEqual(raised.exception.code,1)
        # Restore agreement, bump all three, and the same check passes.
        for file in bump_version.VERSION_FILES:
            (self.root/file).write_text(self.original(file),encoding='utf-8')
        with contextlib.redirect_stdout(io.StringIO()):
            bump_version.bump(self.root,NEXT)
            with self.assertRaises(SystemExit) as raised:
                bump_version.main(['--check'],root=self.root)
        self.assertEqual(raised.exception.code,0)


if __name__=='__main__':
    unittest.main()
