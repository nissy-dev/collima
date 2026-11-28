# 0017. Take screenshots from CI through the same routes, files and workflow

- Status: Accepted
- Date: 2026-11-28

## Context

Design 0010 lets a project review PNG files that CI took itself, instead of a Storybook that collima
captures. What is already decided and must keep holding:

- Every image a build shows lives under the build in R2 and is deleted with it (ADR 0007). Storybook
  files are shared per project by content hash under `files/`, and retention keeps a file while the
  manifest of a kept build lists its hash.
- The workflow's steps are idempotent and guarded by the build's status (`spec/build-lifecycle.ts`);
  supersession, baseline choice, review and default-branch acceptance depend only on statuses and
  snapshot rows.
- An upload token only uploads to its own project (ADR 0003), within the limits of
  `src/worker/limits.ts` (design 0008).

## Decision

An images build is a build whose manifest maps snapshot names to PNG hashes instead of Storybook
paths to file hashes; everything after the manifest is the pipeline that exists.

- **Kind.** `projects.capture` is `storybook` or `images` (`CaptureKind`), set at creation. A D1
  trigger (`projects_keep_capture`) aborts any update that changes it, so no later route can.
  Builds do not repeat the kind: it is read from the project, which cannot change.
- **Declaration.** `POST /api/ci/builds` parses the body at the route into a `Declaration` union
  chosen by the project's kind. `imageManifestOf` turns `images` into a `Manifest` of validated
  name to hash, built without a prototype so that a name such as `__proto__` is an ordinary key, and
  refuses duplicates, more images than `MAX_SNAPSHOTS_PER_BUILD`, a declared total above
  `MAX_BUILD_MB` and an image above `MAX_IMAGE_MB`. Names are not branded: they are validated once at
  the route and read back from the stored manifest, where a brand would only be a cast. The manifest is stored at
  `builds/<id>/manifest.json` as for a Storybook, so the missing-file check, finalize and retention
  read it unchanged.
- **Upload.** `PUT /api/ci/builds/:id/files/:hash` stores a PNG at `files/<projectId>/<hash>` with
  the same reservations against `MAX_BUILD_MB` and `UPLOAD_MB_PER_DAY`. For an images project it
  first runs `checkPng`, which inflates the whole file piece by piece without holding the pixels (decoding a tall image while answering a request would use more memory than a Worker has), and answers 400 with the reason if `decodePng` could not read the
  pixels, and 413 above `MAX_IMAGE_MB`. Checking the header alone was not enough: a truncated PNG
  with a valid header became a baseline unread, since a new snapshot is not decoded, and then failed
  the compare step of every later build that changed it. An image the project already has is neither stored nor counted.
  Finalize sums the stored size of every name's image (`bytesToStore`), since the store step copies
  an image once per name, and refuses above `MAX_BUILD_MB`.
- **Workflow.** `runCapture` reads the project's kind before its first step; it may read it outside
  a step because the kind never changes, so a replay reads the same. For `images`, `planImages` inserts
  one `queued` snapshot per name with `viewport = NO_VIEWPORT` (0), and `store #i` steps run
  `storeImagesBatch`, which copies each PNG from `files/` to
  `builds/<id>/snapshots/<sid>/current.png` and marks it `captured` with the header's size. It has
  no browser driver among its arguments. `close browsers` is skipped. From `choose baseline` on, the
  steps are the existing ones.
- **Decoding.** `decodePng` inflates at most `(width x channels + 1) x height` bytes and fails
  beyond that, for every PNG.
- **Storybook routes.** The routes and MCP fields that open a Storybook answer 404 or leave the
  field out when the build's project is `images`.
- **CLI and action.** `vrt upload-images <dir>` declares every `*.png` under `<dir>` by relative
  path without the extension, uploads the missing hashes, finalizes and waits, through the same
  client as `vrt upload`. The action runs it when `images-dir` is set.

## Alternatives

- **Separate routes for images builds** (under a new CI path): the token check, the daily
  reservations, finalize and polling would be written twice, and the feature map would grow by four
  rows that differ only in the body.
- **Store each PNG under the build at upload**: snapshot ids do not exist before `plan`, and
  without a shared store CI would send every unchanged image again, using `UPLOAD_MB_PER_DAY` on
  images the project already has.
- **Compare straight from `files/` without copying**: reverses ADR 0007. Retention would have to
  know which reviewed builds still show a shared file, the race that ADR removed.
- **A kind per build instead of per project**: allows one project's baselines to mix screenshots
  from Browser Run and from CI, which design 0010 rules out.
- **A nullable `viewport` column**: SQLite treats NULLs as distinct in `UNIQUE (build_id, story_id,
  viewport)`, so duplicate names would be accepted, and changing the constraint means rebuilding
  the table. `0` keeps the constraint and is never a valid Storybook viewport (200 to 3840).

## Consequences

- Retention, supersession, baselines, review, GitHub reporting and MCP need no images branch, and
  the model keeps one lifecycle with an `images` option.
- An images build still passes through the `capturing` status while its images are copied, and gets
  a capture key that `/_capture/` ignores for it. The status name stays, so the model, the SQL guards
  and the replay test do not fork.
- The model never lets an images snapshot fail to render: finalize waits for every declared image and
  each was checked at upload. The store step still marks a snapshot `error` if its image is missing
  from R2, which would fail the build like a render error.
- Every new image costs one R2 read and one write at the store step, besides the upload.
- `viewport = 0` is a sentinel every reader of snapshots must respect: the UI shows width and height
  for it, and Storybook links are not built for it.
- A project cannot switch kinds; a team that wants both runs two projects.

## Enforced by

- `migrations/0011_capture_kind.sql` — the check constraint and the trigger that refuses a change
- `test/images.test.ts` — each kind refuses the other's declaration; readable pixels, names and
  `MAX_IMAGE_MB` are checked before storing; an images build finishes without opening a browser;
  Storybook links are refused or left out for it
- `test/png.test.ts` — decoding fails past the header's size instead of inflating further
- `spec/build-lifecycle.ts` — "a build of a project that uploads images never opens a browser"
- `test/state-map-images.test.ts` — the images world replays against the Worker
- `test/node/cli.test.mjs` — `vrt upload-images` declares names by path and sends missing hashes
