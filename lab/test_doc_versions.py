"""The released version the reader pages name is the one package.json declares.

The README, the status page and the changelog header each state which source
release this checkout holds, in English and in Arabic. When a release is cut
and one of them is left behind, the pages contradict each other and a reader
cannot tell which statement is true. This check reads the version from
package.json and fails, naming the file and line, when any of those statements
names a different released version, when it appears twice, or when it is gone.
"""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# One tight pattern per statement. Each is anchored to the fixed phrase the
# page opens its claim with, so ordinary prose that happens to carry a version
# number never matches, and the captured group may only be a full X.Y.Z number.
STATEMENTS = (
    (ROOT / 'README.md', re.compile(r'^Source release: (0\.\d+\.\d+)[,.]'), 'README status paragraph'),
    (ROOT / 'README.ar.md', re.compile(r'^إصدار المصدر: (0\.\d+\.\d+)[،,]'), 'Arabic README status paragraph'),
    (ROOT / 'docs' / 'reference' / 'status.md',
     re.compile(r'^\| Source release \| (0\.\d+\.\d+)[,;]'), 'status table row'),
    (ROOT / 'docs' / 'reference' / 'status.ar.md',
     re.compile(r'^\| إصدار المصدر \| الإصدار (0\.\d+\.\d+)[،;]'), 'Arabic status table row'),
    (ROOT / 'CHANGELOG.md', re.compile(r'^This source release is (0\.\d+\.\d+)\.'), 'changelog header'),
    (ROOT / 'CHANGELOG.ar.md', re.compile(r'^إصدار المصدر هو (0\.\d+\.\d+)\.'), 'Arabic changelog header'),
)


def declared_version():
    return json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']


def find_versions(text, pattern):
    """Return [(line number, version)] for every line the statement pattern matches."""
    return [(number, match.group(1)) for number, match in
            ((number, pattern.match(line)) for number, line in enumerate(text.splitlines(), 1))
            if match]


def disagreements(release, statements=STATEMENTS):
    """Return one sentence per statement that is gone, repeated or names another release."""
    wrong, missing, repeated = [], [], []
    for path, pattern, label in statements:
        hits = find_versions(path.read_text(encoding='utf-8'), pattern)
        if not hits:
            missing.append(f'{path.relative_to(ROOT)}: the {label} is gone')
        elif len(hits) > 1:
            repeated.append(f'{path.relative_to(ROOT)}: the {label} appears on lines '
                            + ', '.join(str(number) for number, _ in hits))
        else:
            number, version = hits[0]
            if version != release:
                wrong.append(f'{path.relative_to(ROOT)}:{number}: says {version}, package.json says {release}')
    return missing + repeated + wrong


class DocumentVersionTests(unittest.TestCase):
    def test_every_statement_names_the_declared_release(self):
        release = declared_version()
        self.assertTrue(re.fullmatch(r'0\.\d+\.\d+', release),
                        f'package.json declares {release!r}, not an X.Y.Z source release')
        self.assertEqual(disagreements(release), [], 'a version statement disagrees with package.json')


class CheckerSelfTests(unittest.TestCase):
    """The checker must not wave through the cases it exists to catch."""

    def test_prose_carrying_a_version_number_does_not_match(self):
        prose = ('Version 0.13.1 makes the update available again.\n'
                 '| 0.1.x | In development | Fixed on `main` |\n'
                 '- The manifest of 0.13.10 drops a declaration.\n'
                 '  إصدار المصدر: 0.9.0 كان أول إصدار موقّع.\n')
        for _, pattern, _ in STATEMENTS:
            self.assertEqual(find_versions(prose, pattern), [])

    def test_a_wrong_version_is_found_and_located(self):
        text = ('unrelated line\n'
                'Source release: 0.13.1, published yesterday.\n'
                'more prose\n')
        self.assertEqual(find_versions(text, STATEMENTS[0][1]), [(2, '0.13.1')])

    def test_the_checker_passes_the_release_and_reports_another_one(self):
        class Page:
            def __init__(self, text):
                self.text = text

            def read_text(self, encoding='utf-8'):
                return self.text

            def relative_to(self, root):
                return 'page.md'

        pattern, label = STATEMENTS[0][1], STATEMENTS[0][2]
        agreeing = (Page('Source release: 0.13.11, published.\n'), pattern, label)
        other = (Page('Source release: 0.13.1, published.\n'), pattern, label)
        self.assertEqual(disagreements('0.13.11', [agreeing]), [])
        self.assertEqual(disagreements('0.13.11', [other]),
                         ['page.md:1: says 0.13.1, package.json says 0.13.11'])

    def test_the_arabic_statement_is_found_when_it_names_the_release(self):
        text = 'إصدار المصدر هو 0.13.11. راجع أحدث إصدار على GitHub.\n'
        self.assertEqual(find_versions(text, STATEMENTS[5][1]), [(1, '0.13.11')])


if __name__ == '__main__':
    unittest.main()
