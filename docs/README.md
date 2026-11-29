# Decisions

How to set up and use collima is in the [user guide](guide/README.md), and how to develop it in
[Develop collima](development.md). This page indexes the decisions behind it. What the service
protects and from whom is in the [threat model](threat-model.md).

Two kinds of records, both numbered and never renumbered:

- **Design docs** (`docs/design/`): what to build and why, written before the code. They name the
  features (rows in `spec/features.ts`) and the states (`spec/*.ts` models) the change adds or
  changes, what is out of scope, the security and cost impact, and how it will be verified.
- **ADRs** (`docs/adr/`): one architectural decision each, with the options that were rejected.

Every record ends with the checks that enforce it. A decision that no lint, type, test or model
holds the code to is a wish: say so under `Not enforceable:` with the reason, and prefer finding a
check. `test/node/docs.test.mjs` fails when a record misses a section, names a file that does not
exist, or is missing from the index below.

Copy `design/0000-template.md` or `adr/0000-template.md` to start one. To change a decision, write a
new record and set the old one's status to `Superseded by NNNN`.

## Design docs

- [0001. Store each build's images under the build](design/0001-per-build-images.md)
- [0002. Tell a deployment when the template has a newer commit](design/0002-template-update-notice.md)
- [0003. Publish one project as a read-only demo](design/0003-public-demo.md)
- [0004. Keep MCP tokens read-only](design/0004-read-only-mcp-tokens.md)
- [0005. Require trusted CI provenance for automatic decisions](design/0005-authenticated-ci-provenance.md)
- [0006. Find builds and snapshots in long lists](design/0006-find-builds-and-snapshots.md)
- [0007. Accept default-branch builds by branch, like other services](design/0007-auto-accept-default-branch.md)
- [0008. Bound what CI can store in a day](design/0008-daily-upload-limits.md)
- [0009. Keep capture steps within their timeout](design/0009-capture-steps-within-their-timeout.md)
- [0010. Review screenshots taken in CI](design/0010-screenshots-from-ci.md)
- [0011. Publish several demo projects, including screenshots from Vitest](design/0011-several-demo-projects.md)
- [0012. Bound the snapshots CI can add in a day, and what the CLI reads](design/0012-daily-snapshot-limit.md)
- [0013. Only the newest build of a branch is reviewed](design/0013-review-the-newest-build.md)

## ADRs

- [0001. Record decisions and the checks that enforce them](adr/0001-record-decisions.md)
- [0002. Run entirely in the user's Cloudflare account](adr/0002-cloudflare-only.md)
- [0003. People sign in through an identity provider; programs get scoped tokens](adr/0003-sign-in-and-tokens.md)
- [0004. Serve uploaded Storybooks sandboxed behind capability links](adr/0004-sandboxed-storybooks.md)
- [0005. Model state machines and the feature map in TypeScript](adr/0005-models-in-typescript.md)
- [0006. Prefer deterministic checks to review and comments](adr/0006-deterministic-checks.md)
- [0007. Store each build's images under the build](adr/0007-per-build-image-storage.md)
- [0008. Record the template commit at deploy and compare it when the UI is opened](adr/0008-template-update-notice.md)
- [0009. Test the deployed Worker end to end on a throwaway stack that the test deletes](adr/0009-throwaway-e2e-stack.md)
- [0010. Isolate the public demo and deploy it as a reproducible persistent stack](adr/0010-isolated-public-demo.md)
- [0011. Bound browser sessions capture untrusted stories in retryable batches](adr/0011-bound-browser-sessions.md)
- [0012. MCP tokens can read results but cannot review them](adr/0012-read-only-mcp.md)
- [0013. Bind automatic decisions to GitHub Actions provenance](adr/0013-trusted-ci-provenance.md)
- [0014. Search builds on the server and snapshots in the browser](adr/0014-search-builds-on-server-snapshots-in-browser.md)
- [0015. Trust the upload token and accept default-branch builds by branch](adr/0015-auto-accept-default-branch-by-branch.md)
- [0016. Serve uploaded Storybooks sandboxed behind short-lived links](adr/0016-short-lived-storybook-links.md)
- [0017. Take screenshots from CI through the same routes, files and workflow](adr/0017-screenshots-from-ci-through-the-same-pipeline.md)
- [0018. Isolate several public demo projects, scoped by configuration](adr/0018-several-isolated-demo-projects.md)
- [0019. Remember the pull request comment by its id](adr/0019-remember-the-pull-request-comment.md)
