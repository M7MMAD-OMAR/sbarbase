# website/src

## Overview

website/src is the source of the base.sbarah.com static site. Build-time TypeScript prerenders every page: content.ts holds all copy, links and install commands for the Arabic and English pages, layout.ts supplies the shared page chrome (document head, top bar, footer, escaping, icons), render.ts composes the home page with its two inline SVG diagrams, docs.ts renders the repository docs (the docs maps, both changelogs, docs/guides, docs/explain and docs/reference) into full pages, and agents.ts builds the machine-facing extras: llms.txt, llms-full.txt and the per-language changelog Atom feed.

style.css is the single stylesheet, served at /style.css: light and dark palettes, self-hosted fonts and the responsive rules. app.js is the only browser code, served at /app.js by every page: the prerendered HTML stays fully readable without it, and it only adds the theme toggle, the request walkthrough player and the copy buttons. Nothing here runs a server; every renderer returns strings for the site build.

## Interface

- [website/src/app.js:top level] browser module served at /app.js by every page; adds the theme toggle, the request walkthrough and the copy buttons; the prerendered page stays readable without it.
- [website/src/app.js:page-data] consumes the #page-data JSON block for the play, pause, copy and copied labels.
- [website/src/content.ts:Lang] language union 'ar' | 'en'.
- [website/src/content.ts:repo] constant GitHub URL of the repository, used across pages and feeds.
- [website/src/content.ts:docPage] docPage(lang, slug) builds docs URLs: Arabic under /docs/, English under /en/docs/; slug '' is the docs map.
- [website/src/content.ts:links] links(lang) returns repo, docs, docker, quickstart, server, changelog, security and license URLs; docs stay on the site, security and licence on GitHub.
- [website/src/content.ts:commands] commands: the five install commands, identical in both languages; the copy buttons copy these strings verbatim.
- [website/src/content.ts:content] content: the full ar and en copy (titles, nav, walkthrough steps, diagram labels, install notes, footer text) consumed by layout, render, docs and agents.
- [website/src/layout.ts:SITE] site origin constant https://base.sbarah.com.
- [website/src/layout.ts:esc] esc(s) escapes ampersands, angle brackets and double quotes for HTML and attribute interpolation.
- [website/src/layout.ts:icon] icon(name, cls) renders one inline SVG icon from a fixed path table: arrow, down, github, play, pause, replay, copy, sun, moon, book, edit, external.
- [website/src/layout.ts:homeOf] homeOf(lang) returns '/' for Arabic and '/en/' for English.
- [website/src/layout.ts:head] head(lang, o) builds the document head: charset, viewport, color scheme, title, description, canonical, hreflang alternates, Open Graph and Twitter card, extra tags, favicon, font preload, /style.css and /app.js.
- [website/src/layout.ts:topbar] topbar(lang, o) builds the skip link and the header: brand, section nav, docs link, theme button, language switch, GitHub link.
- [website/src/layout.ts:footer] footer(lang) builds the footer: docs, changelog, security, licence, sbarah.com and support links plus the trademark line.
- [website/src/layout.ts:pageData] pageData(data) renders the #page-data JSON script block consumed by app.js.
- [website/src/docs.ts:Source, Page] exported types: Source {path, lang, slug} and Page {source, url, other, title, description, html, ids, markdown}.
- [website/src/docs.ts:DIRECTORIES] the rendered doc directories: docs/guides, docs/explain, docs/reference.
- [website/src/docs.ts:sources] sources() lists docs/README.md, docs/README.ar.md, CHANGELOG.md, CHANGELOG.ar.md plus every .md in DIRECTORIES as Source entries.
- [website/src/docs.ts:rewrite] rewrite(from, href, set) maps one Markdown href: pages in the set become site URLs, docs images become site-root paths, the rest become GitHub blob or tree links.
- [website/src/docs.ts:images] images() returns the doc-referenced image paths recorded while rewriting.
- [website/src/docs.ts:docs] docs(modified) renders every source into a Page: HTML through a pinned Marked renderer, heading anchors, side navigation, JSON-LD, alternates and agent Markdown.
- [website/src/docs.ts:diagrams] diagrams() lists the docs/diagrams/*.svg files, served next to the pages.
- [website/src/docs.ts:repoFile] repoFile(path) resolves a repository path to a file URL.
- [website/src/agents.ts:llms] llms(pages) builds llms.txt: grouped English doc links as index.md plus start-here, changelog and historical records.
- [website/src/agents.ts:llmsFull] llmsFull(pages) builds llms-full.txt: every English non-history page as Markdown under its absolute URL comment.
- [website/src/agents.ts:changelogFeed] changelogFeed(lang, updated) builds the per-language Atom feed of the changelog with GFM-rendered notes and rewritten links.
- [website/src/render.ts:render] render(lang) builds the prerendered home page for '/' (Arabic) or '/en/' (English): hero, explainer video, hierarchy and request figures, walkthrough player, install steps.
- [website/src/style.css:@font-face] self-hosted fonts: Hand (hand.woff2), Body Arabic (arabic.woff2, Arabic unicode ranges), Body Latin (latin.woff2), all font-display swap.
- [website/src/style.css:theme variables] light and dark palettes as custom properties with the coral #E06A4B accent; the diagrams sit on the light paper card in both themes.
- [website/src/style.css:.hier-compact] compact hierarchy figure, hidden by default; it replaces .hier-figure under 640 px.
- [website/src/style.css:.docs-nav-compact] the docs side list collapsed into a details block under 900 px.

## Invariants

- [website/src/app.js:reduced] all walkthrough motion is skipped under prefers-reduced-motion: reduce; the figure then stays in the stepped state.
- [website/src/app.js:draw] the walkthrough loop is five steps of 2400 ms, 12000 ms total, wrapping to the start; [website/src/render.ts:render] sets the matching seek range 0 to 11999.
- [website/src/app.js:theme] the theme falls back to prefers-color-scheme when data-theme is unset; saved values other than light or dark are ignored.
- [website/src/app.js:walk] the walkthrough auto-plays only when 35 percent visible and not manually stepped; it pauses when out of view or when the document is hidden.
- [website/src/app.js:copy] when clipboard writing fails, the button falls back to selecting the step's command text.
- [website/src/content.ts:commands] the five install commands are identical in both languages.
- [website/src/content.ts:content] the page copy contains no long dashes; a repository test refuses them.
- [website/src/content.ts:links] docs links stay on the site; the security policy and licence stay on GitHub.
- [website/src/layout.ts:head] x-default hreflang points at the Arabic page.
- [website/src/layout.ts:topbar] with sectionBase '' the menu links stay in-page anchors (home page); otherwise they carry the home path plus anchor. The docs link is rendered only when sectionBase is non-empty, so the home page top bar has no docs link.
- [website/src/layout.ts:pageData] the less-than sign inside the #page-data JSON is escaped so the script block cannot close early; [website/src/render.ts:render] and [website/src/docs.ts:docs] do the same for their JSON-LD blocks.
- [website/src/docs.ts:sourceOf] X.md is the English page, X.ar.md the Arabic one; docs/README maps to slug '' and CHANGELOG files to slug 'changelog'.
- [website/src/docs.ts:rewrite] links into the rendered set stay on the site; docs images serve from the site root only when the file exists; every other relative link becomes a GitHub blob link, tree for directories.
- [website/src/docs.ts:rewrite] absolute URLs, fragment-only and empty hrefs pass through unchanged, and paths escaping the repository are left alone.
- [website/src/docs.ts:markdown] headings use GitHub's slug anchors so existing deep links land; the description is the first non-image paragraph, truncated to 180 characters at a word boundary.
- [website/src/docs.ts:markdown] a leading language-switch line is stripped before rendering; tables are wrapped for horizontal scrolling; external links gain rel noopener noreferrer.
- [website/src/docs.ts:markdown] every fenced code block is built as div.code holding the pre and its own copy button, with the block text in data-copy and the copy label as the button text and aria-label.
- [website/src/docs.ts:navigation] the side list is read from the docs map of the same language: one group per level-2 heading holding a list, each entry its first link; entries outside the set point at GitHub.
- [website/src/docs.ts:docs] docs render at build time from ../docs with one pinned renderer; the rendered set is only the docs maps, both changelogs and DIRECTORIES, and the Markdown sources are not copied.
- [website/src/agents.ts:llms] llms.txt and llms-full.txt cover English pages only; slugs containing -history- are excluded from llms-full.txt and the groups and kept under Historical records in llms.txt.
- [website/src/agents.ts:changelogFeed] a feed entry requires a heading carrying a semver version and a YYYY-MM-DD date; other changelog sections are skipped.
- [website/src/render.ts:render] both diagrams are inline SVG authored left to right and mirrored for Arabic, so the same geometry reads in the reader's direction.
- [website/src/render.ts:render] no external assets beyond the self-hosted fonts; the CSP allows nothing else.
- [website/src/render.ts:render] the install steps and commands correspond by index; each command renders with installSteps[i].
- [website/src/style.css:theme variables] dark applies through data-theme "dark" or the system scheme unless data-theme "light" is forced, matching app.js; the diagrams keep the light paper card in both themes so their ink colours never change.
- [website/src/style.css:.video-frame] the explainer frame and video are painted #F5EFE3 in both themes and clipped, so no other background shows at the rounded corners or behind the controls.
- [website/src/style.css:media] smooth scrolling and element transitions apply only under prefers-reduced-motion: no-preference.

## Side Effects

- [website/src/agents.ts:changelogFeed] build time: readFileSync of CHANGELOG.md or CHANGELOG.ar.md from the repository root.
- [website/src/docs.ts:sources] build time: readdirSync over docs/guides, docs/explain and docs/reference; readFileSync of every Markdown source, both docs maps and the diagram SVGs for viewBox sizes; statSync existence checks.
- [website/src/docs.ts:rewrite] records referenced docs image paths in a module-level set that images() returns.
- [website/src/app.js:theme] runtime: reads and writes the localStorage key sbarbase-theme inside try/catch, failing silently when storage is unavailable.
- [website/src/app.js:copy] runtime: writes the button's data-copy text through navigator.clipboard and resets the label after a 2000 ms timeout.
- [website/src/app.js:seen] runtime: IntersectionObservers mark the current topbar link (rootMargin -35% 0px -55% 0px) and start or stop the walkthrough at 35 percent visibility; visibilitychange pauses playback.
- [website/src/app.js:frame] runtime: a requestAnimationFrame loop moves the packet along the SVG wires and updates classes, aria-pressed attributes and the seek value.
- [website/src/render.ts:render] runtime: the home page loads /media/explainer.<lang>.mp4 with its poster and per-language captions track.
- [website/src/style.css:@font-face] runtime: the browser fetches /assets/hand.woff2, /assets/arabic.woff2 and /assets/latin.woff2.

## Verification

- Run: `bun test`
