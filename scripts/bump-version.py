"""Set the release version once, in the three files that carry it together.

Usage:
  /usr/bin/python3 scripts/bump-version.py 0.13.12
  /usr/bin/python3 scripts/bump-version.py --check

The edit is text only: the "version" line of each file is replaced and every
other byte stays as it is, so the diff shows one number per file. A version is
three numbers and must be newer than the one the files carry now. A release
also updates pages this tool never touches; it names them when it is done.
"""
import argparse
import json
import os
import re
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
VERSION_FILES=('package.json','release.json','deploy/capabilities/registry.json')
SEMVER=re.compile(r'\d+\.\d+\.\d+$')
HAND_UPDATED=('README.md','README.ar.md','docs/reference/status.md','docs/reference/status.ar.md',
              'CHANGELOG.md','CHANGELOG.ar.md')


def versions(root):
    """The version each file carries, parsed from the JSON."""
    try:
        return {file: json.loads((root/file).read_text(encoding='utf-8'))['version'] for file in VERSION_FILES}
    except (OSError,ValueError,KeyError) as error:
        raise SystemExit('Cannot read the version of the three files: '+str(error))


def report(root):
    """Print each file's version; True when all three agree."""
    found=versions(root)
    for file,value in found.items():print(f'{file}: {value}')
    carried=sorted(set(found.values()))
    if len(carried)!=1:
        print('The version files disagree; a release needs one version in all three.')
        return False
    print(f'All three files carry {carried[0]}.')
    return True


def write(root,file,text):
    """Replace the file in one step: a crash leaves the old content or the new one."""
    target=root/file
    temporary=target.with_name(target.name+'.staging')
    try:
        temporary.write_text(text,encoding='utf-8')
        os.replace(temporary,target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def bump(root,new):
    """Set new in all three files, or refuse without writing anything."""
    if not SEMVER.fullmatch(new):
        raise SystemExit('Refusing '+new+': a version is three numbers, like 0.13.12.')
    found=versions(root)
    carried=sorted(set(found.values()))
    if len(carried)!=1:
        raise SystemExit('The version files disagree ('+', '.join(f'{file}: {value}' for file,value in found.items())
                         +'); run --check, align them, then bump.')
    old=carried[0]
    if [int(part) for part in new.split('.')] <= [int(part) for part in old.split('.')]:
        raise SystemExit(f'Refusing {new}: it is not newer than {old}.')
    pattern=re.compile(r'(?P<prefix>\s*"version":\s*")'+re.escape(old)+r'(?P<suffix>",?)')
    # Every file is checked before the first one is written, so a bad count in the
    # last file leaves the first two as they were.
    updated_files=[]
    for file in VERSION_FILES:
        updated,count=pattern.subn(lambda match: match.group('prefix')+new+match.group('suffix'),
                                   (root/file).read_text(encoding='utf-8'))
        if count!=1:
            raise SystemExit(f'{file}: expected exactly one "version": "{old}" line, found {count}.')
        updated_files.append((file,updated))
    for file,updated in updated_files:
        write(root,file,updated)
        print(f'{file}: {old} -> {new}')
    print('A release also updates these by hand; this tool does not touch them:')
    for page in HAND_UPDATED:print('  '+page)


def main(argv=None,root=None):
    parser=argparse.ArgumentParser(description='Set the version in package.json, release.json and '
                                   'deploy/capabilities/registry.json together.')
    parser.add_argument('version',nargs='?',help='the new version, for example 0.13.12')
    parser.add_argument('--check',action='store_true',help='print the version of each file and fail when they disagree')
    args=parser.parse_args(argv)
    root=root or ROOT
    if args.check:
        if args.version is not None:parser.error('--check takes no version')
        raise SystemExit(0 if report(root) else 1)
    if args.version is None:parser.error('give the new version, or --check')
    bump(root,args.version)


if __name__=='__main__':main()
