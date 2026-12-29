# Documentation Diagrams

## Overview

This directory holds the 13 explanatory diagrams of the sbarbase docs, each generated twice by [build.py](./build.py): `name.svg` with English labels and `name.ar.svg` with Arabic labels laid out right to left. One builder function per diagram draws it once with coordinates written left to right; the Arabic variant mirrors every x coordinate and sets direction="rtl", so both files come from one description. The diagrams carry the claims used across the explain pages, the guides and the docs README: ownership hierarchy, request path, full stack comparison, key and load isolation, trust and threat boundaries, provisioning and restore flows, the install flow, the docs map and the routing.

Generated files are self-contained: a solid paper background so they read on a dark page, system fonts only, no external fonts, images or scripts, and a `<title>` and `<desc>` that state the claim in words. Colours follow the website: coral marks a shared component and therefore a shared failure boundary, teal marks something that exists once per environment, mustard is an environment's database, and a dashed lilac outline marks something planned and not built.

Developer notes carried from [README.md](./README.md): edit the script, never the SVG files, and regenerate with `/usr/bin/python3 docs/diagrams/build.py`; after editing, render both variants with a headless browser and check that no label leaves its box and that the Arabic variant reads right to left; keep font sizes between 11 and 16 and leave slack in every box, because viewers whose system font is wider will see wider text.

Human-readable introduction: [README.md](./README.md).

## Interface

- [docs/diagrams/build.py:Diagram] class Diagram(name, width, height, lang, title, desc) accumulates SVG parts; box, text, lines, arrow, badge, tag and legend draw shapes, svg() renders the document, x() mirrors x coordinates for lang 'ar'.
- [docs/diagrams/build.py:pick] returns the Arabic or English label for the diagram language.
- [docs/diagrams/build.py:hierarchy, request_path, full_stack, key_isolation, load_isolation, trust, provisioning, restore, install, docs_map, provisioning_sequence, threat_boundaries, routing] thirteen builder functions, one per diagram; each takes lang ('en' or 'ar') and returns a Diagram.
- [docs/diagrams/build.py:DIAGRAMS] tuple of the thirteen builders that main() renders.
- [docs/diagrams/build.py:main] builds every diagram in both languages, writes name.svg and name.ar.svg into the script directory and prints each filename.
- [docs/diagrams/build.py:KINDS] maps the box kinds card, shared, env, db, other, record, warn, borrowed, planned, zone to fill, stroke, stroke width and dash.
- [docs/diagrams/build.py:PAPER, INK, MUTED, CORAL, TEAL, MUSTARD, LILAC, CORAL_INK, TEAL_INK, FONT, MONO] website palette colour constants and system-only font stack constants.
- [docs/diagrams/build.py:ARABIC] compiled regex matching Arabic-block characters in a label.

## Invariants

- [docs/diagrams/build.py:main] each diagram exists exactly twice, name.svg (English) and name.ar.svg (Arabic), generated from one description; the SVGs are generated artifacts, edit the script and regenerate, never hand-edit them (README).
- [docs/diagrams/build.py:Diagram.x] the Arabic variant is the same drawing mirrored: every x coordinate, including arrow path data rewritten in arrow(), passes through x(), which computes width - x - width when lang is 'ar'.
- [docs/diagrams/build.py:Diagram.text] a Latin-only label in the Arabic variant keeps left-to-right order: direction ltr, flipped start/end anchor, and labels starting or ending with punctuation wrapped in U+200E marks so rtl cannot move it.
- [docs/diagrams/build.py:Diagram.svg] every generated file is self-contained: solid paper background rect, role img, a title and desc wired through aria-labelledby, xml:lang, system-only font families; no external fonts, images or scripts.
- [docs/diagrams/build.py:Diagram.__init__] the diagram id, the name without hyphens truncated to 6 characters plus 'a' (Arabic) or 'e' (English), namespaces the marker defs inside each file.
- [docs/diagrams/build.py:KINDS] colour semantics are fixed: coral fills mark shared parts and shared failure boundaries, teal marks one-per-environment parts, mustard an environment's database, dashed lilac planned not built (README, module docstring).
- [docs/diagrams/README.md:Diagrams] after editing, render both variants with a headless browser; no label may leave its box, the Arabic variant must read right to left, font sizes stay between 11 and 16 with slack in every box.

## Side Effects

- [docs/diagrams/build.py:main] writes 26 SVG files (13 diagrams in English and Arabic) into docs/diagrams/, the script's parent directory, overwriting existing files, UTF-8 encoded.
- [docs/diagrams/build.py:main] prints each written filename to stdout.

## Verification

- Run: `bun test`
