import { type FormEvent, useState } from "react";
import { ApiError, api, type McpToken, timeAgo, useResource } from "../api";
import { Button } from "../components/Button";
import { ErrorNote } from "../components/ErrorNote";
import { Page, PageHead } from "../components/Page";
import { RowMain } from "../components/Rows";
import { McpSnippet } from "../components/SetupSnippet";
import { Lede, Muted } from "../components/Text";
import styles from "./TokensPage.module.css";

function NewToken({ onCreated }: { onCreated: (token: string) => void }) {
  const [name, setName] = useState("");
  const [canReview, setCanReview] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<{ token: string }>("/api/tokens", { method: "POST", body: { name, canReview } });
      setName("");
      setCanReview(false);
      onCreated(res.token);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create the token.");
    }
  };

  return (
    <form className={styles.form} onSubmit={submit}>
      <div className={styles.field}>
        <label htmlFor="t-name">Name</label>
        <input
          id="t-name"
          placeholder="Where the token will be used, e.g. my laptop"
          maxLength={100}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <label className={styles.check}>
        <input type="checkbox" checked={canReview} onChange={(e) => setCanReview(e.target.checked)} />
        Allow accepting and rejecting changes
      </label>
      <Button variant="primary">Create token</Button>
      {error && (
        <div className={styles.error}>
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </form>
  );
}

export function TokensPage() {
  const { data, error, reload } = useResource<{ tokens: McpToken[] }>("/api/tokens");
  const [created, setCreated] = useState<string | null>(null);
  if (error) {
    return (
      <Page>
        <ErrorNote>{error.message}</ErrorNote>
      </Page>
    );
  }
  if (!data) return null;

  const revoke = async (token: McpToken) => {
    if (!confirm(`Revoke "${token.name}"? Whatever uses it stops working.`)) return;
    await api(`/api/tokens/${token.id}`, { method: "DELETE" });
    reload();
  };

  return (
    <Page>
      <PageHead title="MCP tokens" />
      <Lede>
        A token lets a coding agent read the builds and screenshots of every project over MCP. What the agent
        does with it is recorded under your name. Uploading from CI uses a project's upload token instead.
      </Lede>
      <NewToken
        onCreated={(token) => {
          setCreated(token);
          reload();
        }}
      />
      {created && <McpSnippet token={created} origin={location.origin} />}

      {data.tokens.length > 0 && (
        <ul className={styles.tokens}>
          {data.tokens.map((token) => (
            <li key={token.id} className={styles.token}>
              <RowMain
                title={token.name}
                detail={`${token.canReview ? "Can read and review" : "Read only"}, created by ${token.owner} ${timeAgo(token.createdAt)}`}
              />
              <Muted>{token.lastUsedAt ? `Last used ${timeAgo(token.lastUsedAt)}` : "Never used"}</Muted>
              <Button onClick={() => revoke(token)}>Revoke</Button>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
