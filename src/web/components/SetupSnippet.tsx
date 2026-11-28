import type { CaptureKind } from "../api";
import styles from "./SetupSnippet.module.css";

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

const WORKFLOWS: Record<CaptureKind, { steps: (origin: string) => string; after: string }> = {
  storybook: {
    after: "that builds your Storybook",
    steps: (origin) => `- run: npm run build-storybook
- uses: <your-org>/collima@main
  with:
    url: ${origin}
    token: \${{ secrets.VRT_TOKEN }}
    storybook-dir: storybook-static`,
  },
  images: {
    after: "that runs your tests, pointing images-dir at the folder of PNG screenshots they write",
    steps: (origin) => `- run: npx vitest run
- uses: <your-org>/collima@main
  with:
    url: ${origin}
    token: \${{ secrets.VRT_TOKEN }}
    images-dir: screenshots`,
  },
};

export function SetupSnippet({
  token,
  origin,
  capture,
}: {
  token: string;
  origin: string;
  capture: CaptureKind;
}) {
  const workflow = WORKFLOWS[capture];
  return (
    <div className={styles.setup}>
      <p>
        <strong>Copy this token now.</strong> It is shown once and cannot be recovered, only replaced.
      </p>
      <pre className={styles.code}>{token}</pre>
      <p>
        Save it as the <code>VRT_TOKEN</code> secret of your repository, then add these steps to the workflow{" "}
        {workflow.after}:
      </p>
      <pre className={styles.code}>{workflow.steps(origin)}</pre>
    </div>
  );
}
