import type { Op } from "./build-lifecycle";

export type Caller = "nobody" | "upload token" | "MCP token" | "signed-in user";

export const CALLERS: Caller[] = ["nobody", "upload token", "MCP token", "signed-in user"];

/** `public`: anyone; `link`: whoever has an unguessable link to a build's Storybook; else exactly these callers. */
export type Access = "public" | "link" | Caller[];

export interface Feature {
  what: string;
  who: "Reviewer" | "CI" | "Agent" | "Capture browser" | "Anyone";
  route: `${"GET" | "POST" | "PUT" | "DELETE"} ${string}`;
  access: Access;
  step?: Op["type"];
}

const reviewer = (what: string, route: Feature["route"], step?: Op["type"]): Feature => ({
  what,
  who: "Reviewer",
  route,
  access: ["signed-in user"],
  step,
});

const ci = (what: string, route: Feature["route"], step?: Op["type"]): Feature => ({
  what,
  who: "CI",
  route,
  access: ["upload token"],
  step,
});

/** Every route the Worker serves, and exactly who it must let in. */
export const FEATURES: Feature[] = [
  {
    what: "See who is signed in, how to sign in, whether a demo is public, and whether an update is available",
    who: "Anyone",
    route: "GET /api/me",
    access: "public",
  },
  {
    what: "List the public demo projects",
    who: "Anyone",
    route: "GET /api/demo",
    access: "public",
  },
  {
    what: "Search the builds of a public demo project, one page at a time",
    who: "Anyone",
    route: "GET /api/demo/projects/:id",
    access: "public",
  },
  {
    what: "See a build and its snapshots in a public demo project",
    who: "Anyone",
    route: "GET /api/demo/builds/:id",
    access: "public",
  },
  {
    what: "Look at a screenshot or diff from a public demo project",
    who: "Anyone",
    route: "GET /api/demo/img/:buildId/:snapshotId/:kind",
    access: "public",
  },
  {
    what: "Open the latest Storybook of a public demo project",
    who: "Anyone",
    route: "GET /api/demo/projects/:id/storybook",
    access: "public",
  },
  {
    what: "Open the Storybook of a build of a public demo project",
    who: "Anyone",
    route: "GET /api/demo/builds/:id/storybook",
    access: "public",
  },
  {
    what: "Start signing in with GitHub",
    who: "Anyone",
    route: "GET /auth/github",
    access: "public",
  },
  {
    what: "Finish signing in with GitHub",
    who: "Anyone",
    route: "GET /auth/github/callback",
    access: "public",
  },
  {
    what: "Sign in as the local developer (localhost only)",
    who: "Anyone",
    route: "POST /api/auth/dev",
    access: "public",
  },
  {
    what: "Sign out",
    who: "Anyone",
    route: "POST /api/auth/logout",
    access: "public",
  },

  ci(
    "Declare the files of a Storybook build, or the screenshots of a build taken in CI",
    "POST /api/ci/builds",
    "create",
  ),
  ci("Upload one file or screenshot of the build", "PUT /api/ci/builds/:id/files/:hash"),
  ci("Start capturing or storing the build", "POST /api/ci/builds/:id/finalize", "finalize"),
  ci("Wait for the result of the build", "GET /api/ci/builds/:id"),

  {
    what: "Browse the Storybook of a build",
    who: "Reviewer",
    route: "GET /_sb/:buildId/:token/*",
    access: "link",
  },
  {
    what: "Load the Storybook of a build while capturing it",
    who: "Capture browser",
    route: "GET /_capture/:buildId/:token/*",
    access: "link",
  },

  reviewer("Look at a screenshot or a diff", "GET /img/:buildId/:snapshotId/:kind"),
  reviewer("List the projects", "GET /api/projects"),
  reviewer(
    "Create a project and its upload token, choosing for good where its screenshots come from",
    "POST /api/projects",
  ),
  reviewer("Replace the upload token of a project", "POST /api/projects/:id/token"),
  reviewer("Search the builds of a project, one page at a time", "GET /api/projects/:id"),
  reviewer("Open the latest Storybook of a branch", "GET /api/projects/:id/storybook"),
  reviewer("Open the Storybook of a build", "GET /api/builds/:id/storybook"),
  reviewer("See a build and its snapshots", "GET /api/builds/:id"),
  reviewer("Accept, reject or undo", "POST /api/builds/:id/review", "review"),
  reviewer("List the MCP tokens", "GET /api/tokens"),
  reviewer("Create an MCP token", "POST /api/tokens"),
  reviewer("Revoke an MCP token", "DELETE /api/tokens/:id"),

  {
    what: "Read builds and screenshots",
    who: "Agent",
    route: "POST /mcp",
    access: ["MCP token"],
  },
];
