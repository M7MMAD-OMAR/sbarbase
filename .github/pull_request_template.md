<!-- The workflow behind this checklist is CONTRIBUTING.md. Keep one concern per pull request. -->

## What this change does

One or two sentences, and the user problem or defect it addresses.

## Checklist

- [ ] One concern: the change and every commit in it serve one purpose.
- [ ] A defect or new refusal has a test that fails before the fix; a new refusal also has a test for the case it must still admit.
- [ ] Docs are updated in the same change, in English and in the Arabic sibling (`.ar.md`) when the page has one.
- [ ] No em or en dashes anywhere in the change.
- [ ] Anything under `lab/` or `deploy/` that starts, stops or configures containers, and any change to admission, provisioning, fencing or recovery, was proven in a named live run and the run is recorded.
- [ ] The statement below is honest: it says what was run, where, and what the change does not prove.

## What was run and what was not

The suites, checks and live runs executed for this change, and the checks deliberately not run, with the reason.
