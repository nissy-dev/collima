const SIGN_IN_VARS = [
  "PUBLIC_URL",
  "GITHUB_ALLOWED_USERS",
  "GITHUB_ALLOWED_ORGS",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
];

/**
 * The built Worker config (dist/collima/wrangler.json) with this run's own names and database id.
 * Sign-in stays off: the E2E signs its session with the throwaway deployment's own key.
 */
export function e2eConfig(built, names, databaseId) {
  if (built.d1_databases?.length !== 1 || built.r2_buckets?.length !== 1 || built.workflows?.length !== 1) {
    throw new Error("The built config must have exactly one D1 database, one R2 bucket and one Workflow");
  }
  return {
    ...built,
    name: names.worker,
    triggers: { crons: [] },
    d1_databases: built.d1_databases.map((d) => ({
      ...d,
      database_name: names.database,
      database_id: databaseId,
    })),
    r2_buckets: built.r2_buckets.map((b) => ({
      ...b,
      bucket_name: names.bucket,
    })),
    workflows: built.workflows.map((workflow) => ({
      ...workflow,
      name: names.workflow,
    })),
    vars: {
      ...built.vars,
      ...Object.fromEntries(SIGN_IN_VARS.map((key) => [key, ""])),
    },
  };
}
