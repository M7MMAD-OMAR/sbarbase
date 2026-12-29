# Film

## Overview

`film/` holds the hand-drawn explainer film toolchain. [core.js](./core.js) is a self-contained canvas drawing library and film runtime: named palettes with colour maths, seeded randomness, hand-drawn strokes and print textures, photo cutout compositing, keyframed camera, a pentatonic score synthesizer, and `defineFilm`, which wires a timeline of scenes into a playable page, builds the player and exposes the `window` render hooks that [render.mjs](./render.mjs) drives through headless Chrome to publish frames, MP4s and contact sheets. [sbarbase-explainer.html](./sbarbase-explainer.html) is the film itself: one page on the server as building metaphor, drawn at 1920x1080 and 24 fps, that loads core.js and timing.js. [build-voice.ts](./build-voice.ts) is a Bun CLI with two modes: timing measures the narration clips and writes [timing.js](./timing.js), and film mixes the trimmed cues onto the film MP4 and publishes one video plus caption pair per language to `website/public/media/`.

The narration script and cue layout live in [narration.json](./narration.json), with cue audio expected at `voice/<lang>/<file>.mp3`. [timing.js](./timing.js) is generated data (`window.TIMING`, total 62.404 s over the problem, building, keys, load and install scenes); build-voice.ts writes it and it must not be edited by hand. Intermediate mixes and trimmed clips are written under `film/out/`.

## Interface

- [film/package.json:scripts] Package hand-drawn-canvas-render, private, ES modules: the script `render` runs `bun render.mjs`; one dependency, puppeteer-core ^25; engines bun >=1.1.0.
- [film/sbarbase-explainer.html:top level] The explainer page: a 1920x1080 canvas with a control bar that loads core.js and timing.js and defines the narrated five scene film (problem, building, keys, load, install); a viewer plays it in a browser and render.mjs renders it headless.
- [film/build-voice.ts:timing] CLI `bun build-voice.ts timing`: measures `voice/<lang>/<file>.mp3` durations, writes film/timing.js with window.TIMING {total, scenes}, then exits.
- [film/build-voice.ts:film] CLI `bun build-voice.ts [film]`: mixes trimmed cues onto the film MP4 (arg 2, default out/sbarbase-explainer.mp4) and writes one MP4 plus one WebVTT per language.
- [film/build-voice.ts:Spec] Consumes film/narration.json: {gap, lead, tail, cues[{file, scene, ar, en}]}; cue audio expected at `voice/<lang>/<file>.mp3`.
- [film/build-voice.ts:media] Output contract: `website/public/media/explainer.<lang>.mp4` (libx264 crf22 slow, copied aac, yuv420p, faststart) plus `explainer.<lang>.vtt` captions, one pair per language.
- [film/build-voice.ts:MAX_SILENCE] Constant 0.9 seconds: maximum permitted silence before any cue in either language.
- [film/core.js:setFormat] Sets format from {ar, width}: short side fixed at 1080 logical units, output dimensions rounded to even pixels, file-scope layers resized; returns {W, H, S, OUT_W, OUT_H}.
- [film/core.js:PALETTES] Six named palettes (paperInk, risoPop, screenSea, pencilMinimal, blueprintNight, doodlePastel) sharing one key set: paper, night, ink, chalk, guide, fills, shade, light, blush, accents, inks, finish.
- [film/core.js:makePalette] Builds a palette by overlaying partial keys on a base palette (name or object, default paperInk).
- [film/core.js:derivePalette] Shifts a palette's fills, accents, inks, shade and blush by hue degrees, saturation factor, lightness delta; paper, ink, night, finish only when overridden.
- [film/core.js:duotone] Two-ink riso palette built from inkA and inkB with paper and finish arguments.
- [film/core.js:usePalette] Replaces the module palette PAL from a palette name or object and returns the copy.
- [film/core.js:pastel] Returns the doodlePastel palette on a named pastel paper (PASTELS key or any CSS colour).
- [film/core.js:mix] Colour maths taking and returning CSS hex: mix, tint, shade, alpha (rgba out), rotateHue, saturate, lighten, ramp, harmony.
- [film/core.js:rng] Seeded PRNG factory; all randomness in films goes through it or hash, noise1, drift.
- [film/core.js:noise1] Smooth 1D value noise, -1..1, a pure function of (x, seed); drift() layers two octaves of it for organic wander.
- [film/core.js:easeIO] Easing family (easeIO, easeOut, easeIn, quint, sine, expo, back, elastic variants), sm(a,b,t) windowing, and frame helpers flicker, pulse, boil.
- [film/core.js:spring] Motion primitives as pure functions of time: damped spring step, settle wobble, anticipate wind-up, breathe idle cycle.
- [film/core.js:key] Keyframe interpolation over [[t, v..., easing?]] segments; one value returns a number, several return an array.
- [film/core.js:keyPath] Keyframes smoothed through a Catmull-Rom curve with one easing over the whole journey; returns an array.
- [film/core.js:twos] Snaps a time to the 12 fps grid: a character pose inside a scene drawn on ones.
- [film/core.js:polyPath] Path2D builders ellPath, circPath, rectPath, roundRectPath, polyPath, hexPath; point-set builders ellPts, blob, smoothPts, curvePath, warp, bez, pathLength, rectPts.
- [film/core.js:spline] Catmull-Rom resample of a polyline about every `step` units; splinePath returns a Path2D; 2-point input stays a straight line.
- [film/core.js:layer] Offscreen canvas at output scale, registered by WeakRef so live layers follow setFormat; transient print plates may be collected.
- [film/core.js:cam] Camera transform (centre, zoom, rotation); camKeys drives it from keyframes with optional handheld drift and returns [x, y, zoom, rot].
- [film/core.js:setView] Shot-wide camera applied by backdrop and viewT, reset each drawn frame; whip() adds a horizontal whip-pan offset; blit draws a layer full-frame.
- [film/core.js:wob] The base hand-drawn stroke: slow coherent wobble along the path, sharp corners preserved, optional pressure taper.
- [film/core.js:crayon] Grainy three-pass wob stroke of offset copies.
- [film/core.js:hatch] Parallel jittered strokes clipped to a path, emitted as one beginPath and stroke.
- [film/core.js:grain] n speckle rectangles clipped to a path.
- [film/core.js:handText] Lettering marks: handText real letters in a handwriting face with two misregistered inks, squiggleText illegible arch rows, scribble accent-colour outlines, construction guide lines, cross.
- [film/core.js:surface] Texture dispatcher reading PAL.finish: ink hatch plus grain, riso rotated halftone, screen straight dot grid, pencil sparse lines, flat nothing.
- [film/core.js:dotScreen] Halftone dots clipped to a path; density is 0..1 or an (x, y) function for gradients.
- [film/core.js:printPlate] Colour separation: reads a white plate canvas, prints ink coverage as multiply-blended halftone dots, coverage capped at maxCov 0.78.
- [film/core.js:paper] Fills the frame with paper colour, optional diagonal light bands and stock grain; resets the transform.
- [film/core.js:night] Dark background with star speckle.
- [film/core.js:hexLattice] Hex lattice iteration and drawing (hexCells, hexPath); effect marks aster, dotBurst, speedLines, loops.
- [film/core.js:seedDot] Motif marks: two-ink anchor dot, ripples, dashedRing, dottedArc, plant, tornEdge, section, stickyNote, thread, signOff signature with progress typing.
- [film/core.js:selfDraw] Reveal devices: progressive stroke selfDraw, blot iris-in of a canvas, circle-clipped iris, hex-cell mosaic, hard-cut montage cards, smear hand-drawn motion blur, flash.
- [film/core.js:badges] Places every card as a round stamp on concentric dashed rings; each card renders once into a module cache.
- [film/core.js:registerPhoto] Registers a photo cutout (metadata plus Image) under a name for place, on and photo.
- [film/core.js:place] Computes placement {x, y, w, h, rot, flip} from size in logical units and optional pivot; on and onAll map photo-unit (u, v) to frame coordinates.
- [film/core.js:photo] Draws the cutout with an elliptical contact shadow (shadow 0 disables, ground y supported); photoFront redraws a clipped region above doodles; photoSheet is the labelled unit-grid debug sheet.
- [film/core.js:backdrop] Pastel product-shot paper with centre light and vignette, then applies the shot camera; nightfall multiplies the frame to night; glow adds screen-blended light.
- [film/core.js:nightShot] Dark shot with moving light pools: draws body once in ink, multiplies to night, redraws body in a chalk palette masked to darkness, adds glows.
- [film/core.js:rim] A point on the photo's real silhouette read from its alpha channel; side is top, bottom, left or right.
- [film/core.js:brush] Brush-pen stroke: pressure taper, slow wander, progress p 0..1 draws it on.
- [film/core.js:wash] Watercolour wash: off-register multiply fill with soft passes and darker rim; gouache is the opaque body colour.
- [film/core.js:doodle] Self-drawing drawing builder: line, lines, fill, wash, text, mark ops; at, wait, layer controls; draw(c, tau) puts fill under wash under line per layer; .end gives finish time.
- [film/core.js:pen] One hand drawing one thing in one call; adds line boil unless o.still.
- [film/core.js:styleSheet] Reference sheets: styleSheet renders every mark in the current palette and finish; paletteSheet adds tint/shade ramps and fill harmony.
- [film/core.js:defineFilm] Wires a film from {palette, timeline of {name, dur, fn, twos}, score, format, fps}; validates, sets canvas and window render hooks, builds the player, waits for photos and fonts before frame 0.
- [film/core.js:__frame] window render hooks for render.mjs: __NDRAW, __fps, __size, __drawFrame(i), __frame(i) PNG dataURL, __grid(n), __strip(a, b), __wav() base64 score, __ready, __error.
- [film/core.js:gridSheet] Canvas sheet of n evenly spaced frames tiled 6 across, labelled with index and time.
- [film/core.js:locate] Maps a drawn frame index to its scene, tau (snapped to 12 fps for twos scenes) and the 12 fps frame index i2.
- [film/core.js:renderWav] Renders the score through an OfflineAudioContext into 16-bit stereo 48 kHz WAV bytes.
- [film/core.js:note] Score building blocks: enveloped oscillator note, decaying seeded noiseBurst, pentHz pentatonic frequency helper.
- [film/render.mjs:render.mjs] CLI: node render.mjs film.html [--out dir] [--ar A:B] [--width n] [--grid N | --strip START,COUNT | --only i,j] [--look name]; one positional film file required.
- [film/render.mjs:findChrome] Chrome executable discovery: CHROME env var, macOS app path, then which for google-chrome, google-chrome-stable, chromium, chromium-browser.
- [film/render.mjs:window.__ready] Page contract: waits up to 60 s for window.__ready or __error, then reads __NDRAW, __fps, __size and calls __frame, __grid, __strip, __wav.
- [film/render.mjs:outputs] Full render publishes `<name>-frames/`, `<name>.mp4`, `<name>-contact.jpg`, optional `<name>-score.wav` and `<name>-final.mp4`, and `<name>-render.json`; previews write `<name>-grid.jpg` or `<name>-strip-<start>.jpg` to out.
- [film/render.mjs:--look] Flags --ar, --width and --look become query parameters ar, w, look on the film URL; --ar is validated as positive numbers joined by :, x or /.
- [film/timing.js:TIMING] window.TIMING = {total: 62.404, scenes: [problem, building, keys, load, install with start, dur, cue offsets, lens]}; the film loads it for narration timing.

## Invariants

- [film/build-voice.ts:missing] Throws before processing if any `voice/<lang>/<file>.mp3` named in narration.json is missing, listing the files.
- [film/build-voice.ts:MAX_SILENCE] Throws when silence between one cue's end and the next cue's start exceeds 0.9 s for either language.
- [film/build-voice.ts:total] Throws when the film's duration differs from the narration total by more than 0.1 s; instructs rerunning timing mode and re-rendering.
- [film/build-voice.ts:starts] Cue k starts at the previous start plus max(ar, en) clip length plus spec.gap; first cue at spec.lead; later scenes begin 0.15 s before their first cue, scene 0 at 0.
- [film/build-voice.ts:trim] Each clip is silence-trimmed at -45 dB on both ends via areverse passes and given a 40 ms adelay lead-in.
- [film/build-voice.ts:mix] Voice mix uses loudnorm I=-16 TP=-1.5, amix normalize=0, mono 96 kbps aac, padded and trimmed to the narration total.
- [film/build-voice.ts:voice] Each caption cue ends 0.2 s after its measured clip length, and the final film mux passes -shortest, so the output stops with the shorter of film and voice track.
- [film/core.js:rng] Math.random is banned in films; every random value must come from seeded rng, hash or noise1 so textures do not boil.
- [film/core.js:setFormat] Short side is always 1080 logical units; OUT_W and OUT_H are rounded to even pixel counts.
- [film/core.js:FPS_OUT] Output is always packed to 24 fps; FPS_DRAW is 12 (poses on twos) or 24 (camera on ones).
- [film/core.js:defineFilm] Throws unless fps is 12 or 24.
- [film/core.js:defineFilm] Throws unless timeline is a non-empty array of scenes with finite positive dur and a fn function.
- [film/core.js:defineFilm] Query parameters ar and w override the film's declared format.
- [film/core.js:defineFilm] The first frame waits for all photo loads and document.fonts.ready; failures set window.__error and log.
- [film/core.js:locate] Throws RangeError for a non-integer or out-of-range frame index; scenes with twos:true get tau snapped to the 12 fps grid when drawn at 24.
- [film/core.js:gridSheet] Sheet count must be an integer 1..240, else throws.
- [film/core.js:place] Throws on an unknown photo name, reminding that photos.js loads after core.js.
- [film/core.js:drawFrame] Every frame starts clean: VIEW cleared, film palette restored, identity transform, alpha 1, source-over, no dash, filter none, shadow off.
- [film/core.js:__frame] A frame whose scene, tau and i2 key matches the previous call returns the cached PNG without redrawing.
- [film/core.js:nightShot] Set the palette before nightShot, never inside body; the chalk pass saves and restores the palette around body.
- [film/core.js:renderWav] Samples are clamped to -1..1 and written as little-endian 16-bit stereo PCM at 48 kHz.
- [film/render.mjs:flags] Exactly one of --only, --grid, --strip allowed; unknown flags, missing values and extra positionals throw.
- [film/render.mjs:integer] Integer bounds: grid 1..240, strip start 0 and count 1..240, only frames 0..1e7, width at least 2; --ar must be positive numbers joined by :, x or /.
- [film/render.mjs:N] Page must report integer N > 0 and fps 12 or 24; requested preview frames must lie inside 0..N-1, else throw.
- [film/render.mjs:errors] Any pageerror or console error aborts the render; the frame loop rechecks after every frame.
- [film/render.mjs:work] Full renders run in a fresh mkdtemp directory; failed renders keep their files and print the path; publish moves only completed artifacts and removes stale same-name companions.
- [film/timing.js:header comment] Generated by build-voice.ts from narration.json and the recorded voice; do not edit.

## Side Effects

- [film/build-voice.ts:spec] Reads film/narration.json via Bun.file at startup (top-level await).
- [film/build-voice.ts:run] Spawns ffprobe (clip and film durations) and ffmpeg per cue per language via execFileSync.
- [film/build-voice.ts:trimmed] Writes `film/out/voice/trimmed/<lang>/<file>.wav`, overwriting; mkdirSync creates the language directories.
- [film/build-voice.ts:voice] Writes `film/out/voice/<lang>.m4a` intermediate mixes.
- [film/build-voice.ts:media] Writes `website/public/media/explainer.<lang>.mp4` and `explainer.<lang>.vtt`.
- [film/build-voice.ts:timing] Writes film/timing.js, logs a scene summary and process.exit(0) in timing mode; console.log progress otherwise.
- [film/core.js:setFormat] At script load reads location.search and applies ar and w overrides.
- [film/core.js:layer] Creates canvas elements via document.createElement; registrations kept in the module array _layers.
- [film/core.js:registerPhoto] Creates Image elements and loads meta.src; console.error on a failed photo load; load promises gate the first frame.
- [film/core.js:defineFilm] DOM: acquires or creates canvas#c, prepends it to body, sets its pixel size.
- [film/core.js:defineFilm] Sets eleven window globals: __drawFrame, __NDRAW, __FILM, __size, __fps, __frame, __grid, __strip and __wav at definition, then __ready once the first frame is shown and __error when photo loads or fonts fail.
- [film/core.js:defineFilm] In ?bare mode rewrites body and canvas cssText and hides .bar elements instead of building the player.
- [film/core.js:buildPlayer] Injects a toolbar (play, sound, scrub, export buttons); playback via requestAnimationFrame and performance.now; sound creates an AudioContext and schedules FILM.score.
- [film/core.js:buildPlayer] Export button writes NDRAW PNGs through showDirectoryPicker (File System Access API); wav button downloads score.wav via an object URL click.
- [film/core.js:renderWav] Renders audio with an OfflineAudioContext (48 kHz, stereo, film length).
- [film/core.js:note] Schedules oscillator and noise-buffer sources on the supplied AudioContext or OfflineAudioContext.
- [film/core.js:usePalette] Module state mutations: PAL palette, VIEW camera, _chalk flag, _badge card cache, _nightLayers canvases.
- [film/core.js:printPlate] Canvas getImageData readbacks in printPlate, mosaic and _profile.
- [film/render.mjs:browser] Launches headless Chrome via puppeteer-core and closes it in finally; opens the film from a file:// URL with bare=1, frame=0 and ar, w, look.
- [film/render.mjs:save] Writes a base64-decoded PNG per drawn frame into `<name>-frames/`; logs progress every 120 frames.
- [film/render.mjs:ff] Spawns ffmpeg for mp4 assembly (crf 18, output 24 fps), the contact sheet (2 fps, scaled to 240 wide, a 6-column tile, one frame) and the optional final audio mux (apad, cut to the film duration with -t, video copied, aac at 192 kbps); stdio inherit.
- [film/render.mjs:work] mkdirSync out, mkdtempSync work dir, renameSync publish, rmSync cleanup; writes `<name>-render.json` metadata.
- [film/render.mjs:findChrome] Reads env CHROME and runs which for chrome binaries.
- [film/timing.js:TIMING] Assigns window.TIMING when the script loads in the page.

## Verification

- Run: `bun test`
