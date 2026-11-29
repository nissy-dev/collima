# collima

**Visual regression testing for Storybook, and for the screenshots your tests take, that costs a few
dollars a month, runs in your own Cloudflare account, and works with your coding agents over MCP.**

CI uploads your built Storybook, and collima screenshots every story in a real browser. Or CI uploads
the screenshots your Vitest or Playwright tests took. collima compares each one with the baseline,
shows what changed so that you can accept or reject it, and reports the result on the pull request.

- **Pay for browser time, not per snapshot.** About $5 a month for 35,000 snapshots and about $17 for
  500,000, on Workers Paid ([estimate](docs/guide/cost-and-limits.md)). Daily budgets keep a mistake
  from turning into a bill.
- **Built for AI agents.** The deployment is an MCP server: Claude Code and other agents can find the
  build of their branch, see which stories changed and look at the screenshots and diffs themselves
  ([MCP](docs/guide/mcp.md)).
- **Yours to run.** Deploy with one button. Screenshots, Storybooks and reviews stay in your own R2
  and D1, with no third-party service in between.

https://github.com/user-attachments/assets/e187a160-b069-4a9e-83b7-22e8cfb6db3d

**Public demo:** https://collima-demo.nissy-dev.workers.dev/

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nissy-dev/collima)

## How it compares

|                            | collima                                    | Chromatic         | Argos         | reg-suit                     |
| -------------------------- | ------------------------------------------ | ----------------- | ------------- | ---------------------------- |
| 35,000 snapshots a month   | about $5 (estimate, Workers Paid included) | $179 (Starter)    | $100 (Pro)    | your CI time and storage     |
| Where screenshots are kept | your Cloudflare account (R2)               | Chromatic's cloud | Argos's cloud | your S3 or GCS bucket        |
| Review                     | accept or reject per snapshot in a web UI  | web UI            | web UI        | a static HTML report per run |

List prices as published in November 2026. The collima figure assumes one second of browser time per
snapshot and has not been measured at that volume yet; see [Cost and limits](docs/guide/cost-and-limits.md).

collima is not the right tool when:

- you need screenshots in several browsers: it captures with Chromium only, through Browser Rendering;
- you want collima to drive your pages through Playwright or Cypress: it captures Storybook stories only,
  though it can review the PNG screenshots your own tests take in CI;
- your code is not on GitHub: any CI can upload, but results are reported only as GitHub commit statuses
  and pull request comments;
- you want a managed service with support: you run it in your own account, and it is a young project.

## What it does

- Captures every story of an uploaded Storybook build with Cloudflare Browser Rendering
- Or reviews the screenshots your tests take in CI (Vitest browser mode, Playwright), uploaded as PNG files
- Compares the screenshots with a baseline, pixel by pixel (diff overlay, side by side, swipe)
- Accept or reject per snapshot, or accept everything that is left
- Reports to GitHub as a commit status and a pull request comment (the status turns green when the changes are accepted)
- Hosts the Storybook of every build
- Captures at several viewport widths
- Exposes the results to coding agents over MCP

## Architecture

| Role                                      | Cloudflare service                                          |
| ----------------------------------------- | ----------------------------------------------------------- |
| API and review UI                         | Workers (Hono) + Static Assets (React)                      |
| Storybook files, screenshots, diff images | R2 (Storybook files by content hash; screenshots per build) |
| Projects, builds, snapshots, reviews      | D1                                                          |
| Capture                                   | Browser Rendering (`@cloudflare/puppeteer`)                 |
| Capture → compare pipeline                | Workflows (each step is retried on its own)                 |

```
CI ──(uploads a Storybook)──▶ Worker ──▶ R2 / D1
                                 │
                                 ▼
                          Workflow: plan → capture → compare → finish
                                 │                         │
                          Browser Rendering        GitHub status / PR comment
```

## Getting started

1. **Deploy** with the button above, and choose how people sign in. See [Set up a deployment](docs/guide/setup.md).
2. **Create a project** in the deployed site and save its upload token as the secret `VRT_TOKEN`. See [Create a project and upload from CI](docs/guide/projects.md).
3. **Upload from CI** with the collima action after building your Storybook:

   ```yaml
   - run: npm run build-storybook
   - uses: <your-org>/collima@main
     with:
       url: https://collima.<your-subdomain>.workers.dev
       token: ${{ secrets.VRT_TOKEN }}
   ```

4. **Review** the changes in the browser and accept or reject them. See [Review changes](docs/guide/reviewing.md).

## Documentation

The [user guide](docs/guide/README.md) covers everything a team needs to run collima:

- [Set up a deployment](docs/guide/setup.md), including how to take updates
- [Create a project and upload from CI](docs/guide/projects.md)
- [Review changes](docs/guide/reviewing.md), how the baseline is chosen, and Storybook hosting
- [Use it from AI agents (MCP)](docs/guide/mcp.md)
- [Authentication](docs/guide/authentication.md)
- [Cost and limits](docs/guide/cost-and-limits.md), including capture speed

## Contributing

How to run collima locally, its tests, the end-to-end test on Cloudflare, dogfooding and the public demo
deployment are in [Develop collima](docs/development.md). Decisions are recorded in
[`docs/`](docs/README.md), and the workflow for coding agents is in `AGENTS.md`.

## License

MIT
