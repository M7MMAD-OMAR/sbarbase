# Website

## Overview

The public product and architecture site at https://base.sbarah.com and its documentation, built as a static bundle into dist/. Arabic is served at / and /docs/, English at /en/ and /en/docs/. This static marketing site is separate from the local administration console and does not run the database platform on Cloudflare. The sbarbase-site Worker serves only dist/, its custom domain is declared in wrangler.jsonc, and no deployment credentials are stored in this repository.

Build and run from website/: bun install --frozen-lockfile, bun run build, then bun run dev. Deploy with bun run build, bun run wrangler deploy --dry-run, then bun run deploy; a docs change reaches the live site only after bun run deploy. A shallow or missing checkout gives no commit dates, so the sitemap and page metadata then carry none; deploy from a full clone. Python is an optional authoring tool for optimize_images.py, not a website runtime or build dependency. The image-loading-browser.ts check needs the lab/mfa-browser dependencies and Chromium installed first.

Human-readable introduction: [README.md](./README.md).

## Interface

- [website/build.ts:top level] build entry (run as bun run build from website/): empties dist/, copies public/, writes both home pages, style.css, app.js, 404.html, per docs page index.html and index.md, llms.txt, llms-full.txt, changelog feeds, diagram and image assets, sitemap.xml.
- [website/build.ts:lastCommit] git log -1 --format=%cs helper returning the last commit date of the given repository paths, used for sitemap lastmod and page metadata; empty string when git fails.
- [website/build.ts:entry] builds one sitemap `<url>` element with loc, optional lastmod, and hreflang ar and en xhtml:link alternates.
- [website/image-loading-browser.ts:image-loading-browser.ts] browser check: serves website/dist locally, drives headless Chromium over the ar and en home pages at 1440 and 390 px widths, asserts image delivery, writes screenshots plus a network JSON.
- [website/image-loading-browser.ts:--baseline] CLI flag: baseline mode drops the WebP selection and transfer budget checks and prefixes artifacts with before- instead of after-.
- [website/optimize_images.py:main] encodes the two served images from the master JPEGs: the explainer poster to WebP at quality 80, method 6; the social card to JPEG at quality 75, optimized, progressive, subsampling 2.
- [src](./src/EGM.md): build-time source of the static site: prerenders the bilingual home page, docs pages, llms.txt and changelog feeds; style.css holds the themes and fonts; app.js adds the only browser interactivity.

## Invariants

- [website/build.ts:shallow] a shallow checkout yields an empty modified map, so the sitemap and page metadata carry no dates; a missing checkout gives the same.
- [website/build.ts] index.html is the Arabic home page, built from render('ar'); en/index.html is the English one.
- [website/build.ts:released] the changelog feed date falls back to the current date when CHANGELOG.md has no recorded commit.
- [website/build.ts:entry] every sitemap url carries both language alternates; docs pages add their source's last commit date as lastmod.
- [website/image-loading-browser.ts:check] any page JavaScript error fails the run; the poster must decode at exactly 1920x1080 and the social image must be image/jpeg at 1200x630.
- [website/image-loading-browser.ts:route] mp4 requests are aborted so the check observes the poster, not the first decoded movie frame.
- [website/image-loading-browser.ts] outside --baseline the poster must end in .webp, be fetched exactly once and stay under 60000 transferred bytes; the social JPEG must stay under 50000 bytes.
- [website/image-loading-browser.ts:fetch] a request whose resolved path escapes website/dist gets 404.
- [website/optimize_images.py:main] exits with an error when the installed Pillow lacks WebP support.
- [website/optimize_images.py:inputs] outputs are always re-encoded from the preserved masters under docs/design/masters, never from previous outputs.

## Side Effects

- [website/build.ts:top level] build time: deletes dist/, recreates it, and copies public/ recursively.
- [website/build.ts:lastCommit] build time: spawns git log and git rev-parse child processes in the repository root.
- [website/build.ts:top level] build time: writes dist/index.html, dist/en/index.html, dist/style.css, dist/app.js, dist/404.html, dist/sitemap.xml, dist/llms.txt, dist/llms-full.txt, both dist changelog feed.xml files, per page index.html and index.md, and every diagram and image asset.
- [website/build.ts:top level] build time: prints the number of built docs pages to stdout.
- [website/image-loading-browser.ts:server] runtime: Bun.serve on 127.0.0.1 with an ephemeral port serving website/dist over HTTP.
- [website/image-loading-browser.ts:image-loading-browser.ts] runtime: launches headless Chromium from ../lab/mfa-browser/node_modules and loads the local site.
- [website/image-loading-browser.ts:SBAR_SITE_IMAGE_ARTIFACTS] reads this environment variable for the artifacts directory, default output/playwright/website-images, which the script creates.
- [website/image-loading-browser.ts:image-loading-browser.ts] runtime: writes a PNG screenshot per language and width plus a before- or after-network.json with the measurements, and prints a JSON summary to stdout.
- [website/optimize_images.py:main] reads docs/design/masters/website-explainer-poster.jpg and website-social.jpg, writes website/public/media/explainer-poster.webp and website/public/assets/social.jpg, and prints each output size.

## Verification

- Run: `bun test`
