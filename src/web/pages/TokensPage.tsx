import { type FormEvent, useState } from "react";
import { ApiError, api, type McpToken, timeAgo, useResource } from "../api";
import { Button } from "../components/Button";
import { ErrorNote } from "../components/ErrorNote";
import { Page, PageHead } from "../components/Page";
import { RowMain } from "../components/Rows";
import { McpSnippet } from "../components/SetupSnippet";
import { Lede, Muted } from "../components/Text";
import styles from "./TokensPage.module.css";

interface CreatedToken {
  id: string;
  token: string;
}

function NewToken({ onCreated }: { onCreated: (created: CreatedToken) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<CreatedToken>("/api/tokens", { method: "POST", body: { name } });
      setName("");
      onCreated(res);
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
  const { data, current, error, reload } = useResource<{ tokens: McpToken[] }>("/api/tokens");
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  if (error && !current) {
    return (
      <Page>
        <ErrorNote>{error.message}</ErrorNote>
      </Page>
    );
  }
  if (!data) return null;

  const revoke = async (token: McpToken) => {
    if (!confirm(`Revoke "${token.name}"? Whatever uses it stops working.`)) return;
    setRevokeError(null);
    const forget = () => created?.id === token.id && setCreated(null);
    try {
      await api(`/api/tokens/${token.id}`, { method: "DELETE" });
      forget();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) forget();
      setRevokeError(err instanceof Error ? err.message : "Could not revoke the token.");
    } finally {
      reload();
    }
  };

  return (
    <Page>
      <PageHead title="MCP tokens" />
      <Lede>
        A token lets a coding agent read the builds and screenshots of every project over MCP. It cannot
        accept or reject changes; reviews require a signed-in person in the collima UI. Uploading from CI uses
        a project's upload token instead.
      </Lede>
      <NewToken
        onCreated={(token) => {
          setCreated(token);
          reload();
        }}
      />
      {created && <McpSnippet token={created.token} origin={location.origin} />}
      {(revokeError ?? error) && <ErrorNote>{revokeError ?? error?.message}</ErrorNote>}

      {data.tokens.length === 0 && <Muted as="p">No MCP tokens yet.</Muted>}
      {data.tokens.length > 0 && (
        <ul className={styles.tokens}>
          {data.tokens.map((token) => (
            <li key={token.id} className={styles.token}>
              <RowMain
                title={token.name}
                detail={`Read only, created by ${token.owner} ${timeAgo(token.createdAt)}`}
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
