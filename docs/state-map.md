# State map and feature map

Generated from `spec/` by `pnpm test`. Do not edit: change `spec/build-lifecycle.ts` or
`spec/features.ts` and run `pnpm test -u`.

## The life of a build

Every way the status of one build can change, and who causes it.

```mermaid
stateDiagram-v2
  accepted --> pending: Reviewer: undo
  accepted --> rejected: Reviewer: reject
  capturing --> comparing: Workflow: baseline
  capturing --> failed: CI: finalize a newer build / Workflow: give up
  comparing --> accepted: Workflow: finish, changed on the default branch / Workflow: finish, new on the default branch
  comparing --> failed: CI: finalize a newer build / Workflow: finish, error
  comparing --> passed: Workflow: finish, same
  comparing --> pending: Workflow: finish, changed / Workflow: finish, new
  [*] --> uploading: CI: create
  pending --> accepted: Reviewer: accept
  pending --> rejected: Reviewer: reject
  rejected --> accepted: Reviewer: accept
  rejected --> pending: Reviewer: undo
  uploading --> capturing: CI: finalize
```

The model behind this picture (`spec/build-lifecycle.ts`) is checked in every order in which CI,
the capture workflow and reviewers can act on the builds of a branch. In each reachable state:

- a build replaced by a newer one stays failed
- a build fails only when it is replaced, its workflow gives up or its story does not render
- a build keeps its verdict once CI finalized a newer build
- a build never gets more than one workflow
- a build of a project that uploads images never opens a browser
- a workflow that is over does not leave its build in progress
- a baseline is an earlier build that was passed or accepted
- once reviews are answered, the status follows from the comparison and the verdict

and from every state, every build can still reach a final status.

`test/state-map.test.ts` replays every transition of the model against the real Worker.

## Who can do what

Every route of the Worker. `test/features.test.ts` checks that no route is missing here and that
each one turns away every caller not named for it.

| Who             | What                                                                                               | Route                                          | Lets in                                |
| --------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------- |
| Anyone          | See who is signed in, how to sign in, whether a demo is public, and whether an update is available | `GET /api/me`                                  | anyone                                 |
| Anyone          | List the public demo projects                                                                      | `GET /api/demo`                                | anyone                                 |
| Anyone          | Search the builds of a public demo project, one page at a time                                     | `GET /api/demo/projects/:id`                   | anyone                                 |
| Anyone          | See a build and its snapshots in a public demo project                                             | `GET /api/demo/builds/:id`                     | anyone                                 |
| Anyone          | Look at a screenshot or diff from a public demo project                                            | `GET /api/demo/img/:buildId/:snapshotId/:kind` | anyone                                 |
| Anyone          | Open the latest Storybook of a public demo project                                                 | `GET /api/demo/projects/:id/storybook`         | anyone                                 |
| Anyone          | Open the Storybook of a build of a public demo project                                             | `GET /api/demo/builds/:id/storybook`           | anyone                                 |
| Anyone          | Start signing in with GitHub                                                                       | `GET /auth/github`                             | anyone                                 |
| Anyone          | Finish signing in with GitHub                                                                      | `GET /auth/github/callback`                    | anyone                                 |
| Anyone          | Sign in as the local developer (localhost only)                                                    | `POST /api/auth/dev`                           | anyone                                 |
| Anyone          | Sign out                                                                                           | `POST /api/auth/logout`                        | anyone                                 |
| CI              | Declare the files of a Storybook build, or the screenshots of a build taken in CI                  | `POST /api/ci/builds`                          | upload token                           |
| CI              | Upload one file or screenshot of the build                                                         | `PUT /api/ci/builds/:id/files/:hash`           | upload token                           |
| CI              | Start capturing or storing the build                                                               | `POST /api/ci/builds/:id/finalize`             | upload token                           |
| CI              | Wait for the result of the build                                                                   | `GET /api/ci/builds/:id`                       | upload token                           |
| Reviewer        | Browse the Storybook of a build                                                                    | `GET /_sb/:buildId/:token/*`                   | whoever has the build's Storybook link |
| Capture browser | Load the Storybook of a build while capturing it                                                   | `GET /_capture/:buildId/:token/*`              | whoever has the build's Storybook link |
| Reviewer        | Look at a screenshot or a diff                                                                     | `GET /img/:buildId/:snapshotId/:kind`          | signed-in user                         |
| Reviewer        | List the projects                                                                                  | `GET /api/projects`                            | signed-in user                         |
| Reviewer        | Create a project and its upload token, choosing for good where its screenshots come from           | `POST /api/projects`                           | signed-in user                         |
| Reviewer        | Replace the upload token of a project                                                              | `POST /api/projects/:id/token`                 | signed-in user                         |
| Reviewer        | Search the builds of a project, one page at a time                                                 | `GET /api/projects/:id`                        | signed-in user                         |
| Reviewer        | Open the latest Storybook of a branch                                                              | `GET /api/projects/:id/storybook`              | signed-in user                         |
| Reviewer        | Open the Storybook of a build                                                                      | `GET /api/builds/:id/storybook`                | signed-in user                         |
| Reviewer        | See a build and its snapshots                                                                      | `GET /api/builds/:id`                          | signed-in user                         |
| Reviewer        | Accept, reject or undo                                                                             | `POST /api/builds/:id/review`                  | signed-in user                         |
| Reviewer        | List the MCP tokens                                                                                | `GET /api/tokens`                              | signed-in user                         |
| Reviewer        | Create an MCP token                                                                                | `POST /api/tokens`                             | signed-in user                         |
| Reviewer        | Revoke an MCP token                                                                                | `DELETE /api/tokens/:id`                       | signed-in user                         |
| Agent           | Read builds and screenshots                                                                        | `POST /mcp`                                    | MCP token                              |
