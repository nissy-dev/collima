# 0010. Review screenshots taken in CI

- Status: Implemented
- Date: 2026-11-28

## Problem

collima captures Storybook stories only. Teams that already take screenshots in their own tests,
with Vitest browser mode (`toMatchScreenshot`) or Playwright (`toHaveScreenshot`), keep the
reference images in git: every change of the UI needs a commit of new images, each branch carries its
own copies, and the only place to look at a difference is the CI log or an artifact. They want what
collima gives Storybook users: a baseline chosen per branch, a diff to look at, accept or reject, and
a status on the pull request, for images their tests already produce. Screenshots from two places do
not compare: the fonts and anti-aliasing of the CI runner differ from Browser Run's, so every image
would show as changed if both kinds met in one baseline.

## Features

Each project chooses, when it is created, where its screenshots come from, and cannot change it:

- `storybook` (the default and what exists today): CI uploads a Storybook and collima captures it.
- `images`: CI uploads PNG files it took itself, and collima stores and compares them.

Rows changed in `spec/features.ts`, with the same routes and callers:

- `POST /api/projects` (signed-in user): takes `capture: "storybook" | "images"`. No route changes
  it afterwards, and a D1 trigger refuses any `UPDATE` of the column.
- `POST /api/ci/builds` (upload token): a project that uploads images declares `images`, a list of
  `{ name, hash, size }`, instead of `files` and `viewports`. Each project accepts only its own kind
  and answers 400 to the other.
- `PUT /api/ci/builds/:id/files/:hash` (upload token): uploads one PNG of an images build. It is
  stored by content hash like a Storybook file, so the CLI only sends images the project does not
  have yet.
- `POST /api/ci/builds/:id/finalize` (upload token): starts the same workflow; for an images build
  the capture step stores the uploaded images instead of opening a browser.

A snapshot of an images build is identified by its name, the path of the PNG under the uploaded
directory without `.png` (button/primary). It is stored as the story id; the title is the
directory and the name the file name. Its viewport is `0`, since CI chose the size; where the UI
shows a Storybook snapshot's viewport (`1280px`), it shows an images snapshot's width and height
(`1280×720`) instead. Routes that
open a Storybook (`GET /api/builds/:id/storybook`, `GET /api/projects/:id/storybook`, the demo
equivalents and the MCP `storybookUrl` and `storyUrl` fields) answer 404 or leave the field out for
images projects.

The CLI gains `vrt upload-images <dir>`: it sends every `*.png` under the directory, named by its
path. The action gains an `images-dir` input; when it is set the action runs `vrt upload-images`
instead of `vrt upload`, and `viewports` must be empty. A token used with the other kind of upload
fails with the project's kind in the message.

## States

`spec/build-lifecycle.ts` gains the option `images`: the capture step stores the uploaded images,
cannot run out of browser budget and never opens a browser, and its comparison never finds a
snapshot that failed to render, since every image was checked at upload. The build statuses and the other steps
are unchanged, so supersession, baselines, review and default-branch acceptance work as they do for
Storybook builds.

New invariant: "a build of a project that uploads images never opens a browser".

## Not doing

- Several kinds in one project, or one review across a Storybook project and an images project.
  A team that wants both creates two projects. A page that groups the builds of one repository and
  branch can come later without changing the data.
- Changing a project's kind. Its baselines would mix screenshots from two environments; create a new
  project instead.
- Palette, 16-bit and interlaced PNGs. Vitest and Playwright write 8-bit RGBA; other PNGs are
  refused at upload with the reason.
- Making the CI environment reproducible. The guide asks teams to pin the runner image and browser
  version; collima cannot tell a font change from a UI change.
- Running Vitest or Playwright for the team, or reading their reference images from git.

## Security

- **Who can call what.** Only a signed-in user creates a project and picks its kind. The upload
  token of an images project can declare, upload and finalize builds of its own project, as the
  token of a Storybook project can; it cannot declare a Storybook, so it never reaches
  `/_capture/` or Browser Run. Read, review and MCP access are unchanged.
- **Untrusted input.** PNG bytes and names come from CI and are untrusted. No JavaScript from an
  images build runs anywhere, so the risks of uploaded Storybooks (`docs/threat-model.md`, T5 and T8
  through the browser) do not apply to it. In their place:
  - A PNG is read at upload, data included but without holding the pixels in memory: signature, header, 8-bit non-interlaced RGB(A) or
    grey, at most `MAX_PNG_PIXELS`, at most `MAX_IMAGE_MB`, and data that inflates and unfilters to
    exactly the size the header states. A file that fails is refused with 400 before it is stored or
    counted, so an image that compare could not read never becomes a baseline.
  - Decoding inflates at most the bytes the header allows (`(width x channels + 1) x height`) and
    fails beyond that, so a deflate bomb cannot exhaust the Worker's memory at compare.
  - Names are 1 to 1000 characters, without control characters, unique within the build, and reach
    D1 only as bound parameters. R2 keys use content hashes and snapshot ids, never names.
- **What an attacker gains.** The holder of an upload token can already make any Storybook render
  any picture, so choosing the images themselves gives them nothing new. They can still pass a build
  on the default branch by uploading images equal to the baseline, as they can today with a
  Storybook (ADR 0015).

## Limits and cost

An images build opens no browser and uses no `BROWSER_MINUTES_PER_DAY`. What CI can spend is bounded
by the limits that already bound uploads:

- `MAX_BUILDS_PER_DAY` bounds builds; `MAX_SNAPSHOTS_PER_BUILD` bounds the images of one build.
- `MAX_BUILD_MB` bounds the declared and the uploaded bytes of one build; `UPLOAD_MB_PER_DAY` bounds
  the bytes stored per day. An image the project already has does not count against the day.
- Declared sizes are CI's word, and the store step copies an image once for each name it is declared
  under. Finalize therefore adds up the stored size of every name's image and refuses a build above
  `MAX_BUILD_MB` with 413, so one image declared under thousands of names cannot fill R2.
- New `MAX_IMAGE_MB` (default 20) bounds one image, below the 95 MB of a Storybook file.
- `MAX_PNG_PIXELS` (3840 x 10000) bounds the pixels one image decodes to, so a compare step costs no
  more CPU than one of a captured story.
- The capture step of an images build copies each image into the build's own folder (ADR 0007), one
  R2 read and write per new image, in batches of `CAPTURE_BATCH` within the step's timeout.

## Verification

- `spec/build-lifecycle.test.ts` — "2 builds of a project that uploads images" keeps every invariant,
  including that it never opens a browser.
- `test/state-map-images.test.ts` — the images world replays against the Worker.
- `test/images.test.ts` — project kind chosen at creation and refused on update; each kind refuses the
  other's declaration; names, PNG validation and `MAX_IMAGE_MB` before storing; an images build
  stores, compares and finishes without opening a browser; no Storybook link for it in the API, the
  Storybook routes or MCP.
- `test/png.test.ts` — a deflate bomb fails to decode without inflating past the header's size.
- `src/web/snapshot-size.test.ts` — width and height in place of the viewport.
- `test/node/cli.test.mjs` — `vrt upload-images` names images by path and uploads only missing ones,
  and the action runs it when `images-dir` is set.
- `src/web/components/SnapshotList.stories.tsx` — an images snapshot shows its width and height in
  place of a viewport, captured by the repository's own visual test.
