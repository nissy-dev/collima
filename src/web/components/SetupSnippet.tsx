import styles from "./SetupSnippet.module.css";

/** Shown once after an MCP token is created: the token and how to give it to an agent. */
export function McpSnippet({ token, origin }: { token: string; origin: string }) {
  const command = `claude mcp add --transport http vrt ${origin}/mcp \\
  --header "Authorization: Bearer ${token}"`;
  return (
    <div className={styles.setup}>
      <p>
        <strong>Copy this token now.</strong> It is shown once and cannot be recovered, only revoked.
      </p>
      <pre className={styles.code}>{token}</pre>
      <p>
        Send it as a bearer token to <code>{origin}/mcp</code>. With Claude Code, for example:
      </p>
      <pre className={styles.code}>{command}</pre>
    </div>
  );
}

/** Shown once after an upload token is created: the token and how to wire it into CI. */
export function SetupSnippet({ token, origin }: { token: string; origin: string }) {
  const workflow = `- run: npm run build-storybook
- uses: nissy-dev/vrt-service@main
  with:
    url: ${origin}
    token: \${{ secrets.VRT_TOKEN }}
    storybook-dir: storybook-static`;
  return (
    <div className={styles.setup}>
      <p>
        <strong>Copy this token now.</strong> It is shown once and cannot be recovered, only replaced.
      </p>
      <pre className={styles.code}>{token}</pre>
      <p>
        Save it as the <code>VRT_TOKEN</code> secret of your repository, then add these steps to the workflow
        that builds your Storybook:
      </p>
      <pre className={styles.code}>{workflow}</pre>
    </div>
  );
}
