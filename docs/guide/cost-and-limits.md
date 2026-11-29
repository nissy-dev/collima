# Cost and limits

What you pay for is, in practice, the time browsers are open and the data stored in R2. There is no
price per snapshot.

## Estimate

These numbers assume Workers Paid ($5 a month) and **one second of browser time per snapshot**.
Locally, this repository's own Storybook needed about 0.3 seconds per snapshot; it has not been
measured on Cloudflare.

| Snapshots per month | Chromatic (list price, November 2026)           | collima (estimate)                              |
| ------------------- | ----------------------------------------------- | ----------------------------------------------- |
| 35,000              | $179 (Starter)                                  | about $5 (about 10 browser hours, all included) |
| 85,000              | $399 (Pro)                                      | about $6 (about 14 extra hours × $0.09)         |
| 500,000             | more than $3,000 (at $0.008 per extra snapshot) | about $17 (about 129 extra hours × $0.09)       |

- Browser Rendering includes 10 hours a month, then costs $0.09 per hour. 10 concurrent browsers are
  included; each one above that costs $2 a month.
- R2 is free up to 10 GB, then $0.015 per GB-month. Each build keeps its own screenshots, so an
  unchanged snapshot is copied rather than shared, which costs one write and its storage until the
  build is deleted. Storybook files are still stored once by content hash.
- D1 and Workers requests are expected to stay within what Workers Paid includes at this scale.

## Limits

These limits are on by default so that a mistake cannot turn into a bill (`vars` in `wrangler.jsonc`).

| Variable                  | Default | What it does                                                                                                                                                                           |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BROWSER_MINUTES_PER_DAY` | `120`   | Browser time budget per day (UTC). Once it is used up, builds fail for the rest of the day and say why. With the default, browser overage cannot exceed about $4.50 a month            |
| `MAX_CONCURRENT_BROWSERS` | `10`    | Browsers open at the same time across the account. A build waits up to about 20 minutes for a free slot rather than open more than the 10 that are included                            |
| `MAX_SNAPSHOTS_PER_BUILD` | `5000`  | Snapshots in one build (stories × viewports)                                                                                                                                           |
| `MAX_BUILD_MB`            | `300`   | Total size of one uploaded Storybook, or of the screenshots of one build taken in CI                                                                                                   |
| `MAX_IMAGE_MB`            | `20`    | Size of one screenshot uploaded by a project that takes screenshots from CI. Larger files are refused before they are stored                                                           |
| `UPLOAD_MB_PER_DAY`       | `2000`  | Storybook files stored per day (UTC) across all projects. Files an earlier build already stored do not count. With the default and `RETENTION_DAYS`, R2 stays below about 60 GB        |
| `MAX_BUILDS_PER_DAY`      | `500`   | Builds declared per day (UTC) across all projects. Sending the same upload again (the CLI retrying) does not count                                                                     |
| `MAX_SNAPSHOTS_PER_DAY`   | `50000` | Snapshots of the builds created in one day (UTC) across all projects. A build that would pass it fails and says why, so that one day cannot fill the D1 database                       |
| `RETENTION_DAYS`          | `30`    | Builds on the default branch are deleted after this many days, with the images and files only they used. The newest good build is kept                                                 |
| `BRANCH_IDLE_DAYS`        | `7`     | Builds on other branches are deleted once the branch has had no build for this many days. Each other branch keeps its two newest commits and its newest good build, whatever their age |
| `BRANCH_KEEP_DAYS`        | `7`     | Builds on other branches this recent are kept even when the branch has two newer commits, so the links on a pull request's earlier commits keep working                                |

Once a daily limit is reached, uploads are refused with HTTP 429 and a message naming the variable
until 00:00 UTC. A build usually stores only the files that changed since the last one, often a few
MB, so the default upload limit fits a few hundred builds a day. `MAX_SNAPSHOTS_PER_DAY` works
differently: the build is accepted, then fails with the message once its snapshots are counted. The
default fits 50 builds of 1,000 snapshots a day; raise it if you capture more.

The default budget (120 minutes a day) is about 7,200 snapshots a day at one second each. Raise
`BROWSER_MINUTES_PER_DAY` if you run builds with thousands of snapshots several times a day. Today's
usage is shown below the list of projects.

The service also avoids captures that are not needed:

- **Identical builds are reused.** When a build uploads exactly the same Storybook, with the same
  viewports, as an earlier build, it copies that build's screenshots without capturing them (re-runs,
  or the default-branch build right after a merge).
- **Outdated builds are stopped.** A new build on a branch stops an older one that is still running on
  the same branch. On the default branch, a pull request from a fork's `main` and a push do not stop
  each other.
- **Browsers are never left open.** They are closed when a build is done, and close themselves after a
  minute if that is missed.

## Capture speed

Captures run in parallel: browsers × pages per browser. Both are `vars` in `wrangler.jsonc`.

| Variable           | Default | What it is                                                                                                                                                                                                   |
| ------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CAPTURE_BROWSERS` | `2`     | Browsers that capture one build at the same time. Workers Free allows 3 concurrent browsers. On Workers Paid, 8 to 10 gets through thousands of snapshots quickly. Never more than `MAX_CONCURRENT_BROWSERS` |
| `CAPTURE_PAGES`    | `4`     | Pages each browser keeps open at the same time                                                                                                                                                               |

For reference: on a local machine (an Apple Silicon Mac running Chrome and the Worker side by side),
900 light stories took about 55 seconds with the defaults. There are no measurements on Cloudflare yet.

A snapshot is only kept once two consecutive screenshots are identical, so a frame caught in the
middle of painting never becomes a snapshot. Capturing 4,500 snapshots a second time produced no
differences.
