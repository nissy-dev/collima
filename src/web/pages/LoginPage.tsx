import { useState } from "react";
import { api, type Me } from "../api";
import { Button, ButtonLink } from "../components/Button";
import { ErrorNote } from "../components/ErrorNote";
import { Muted } from "../components/Text";
import { UpdateNote } from "../components/UpdateNote";
import styles from "./LoginPage.module.css";

const LOGIN_ERRORS: Record<string, string> = {
  forbidden:
    "Your GitHub account is not on this site's allow-list. Ask the person who deployed it to add you.",
  oauth: "GitHub did not complete the sign-in. Try again.",
  state: "The sign-in link expired. Try again.",
};

/** The page the person was opening, without the sign-in error that brought them back here. */
function currentPage(): string {
  const url = new URL(location.href);
  url.searchParams.delete("error");
  return url.pathname === "/login" ? "/" : url.pathname + url.search;
}

export function LoginPage({ me, onDone }: { me: Me; onDone: () => void }) {
  const [error, setError] = useState<string | null>(
    LOGIN_ERRORS[new URLSearchParams(location.search).get("error") ?? ""] ?? null,
  );

  const continueLocally = async () => {
    try {
      await api("/api/auth/dev", { method: "POST" });
      history.replaceState(null, "", currentPage());
      onDone();
    } catch {
      setError("Could not sign in. Check DEV_USER in .dev.vars.");
    }
  };

  return (
    <main className={styles.login}>
      <UpdateNote available={me.updateAvailable} compact />
      <h1>collima</h1>
      <Muted as="p">Sign in to review screenshots.</Muted>
      {error && <ErrorNote>{error}</ErrorNote>}
      {me.auth.github && (
        <ButtonLink variant="primary" block href={`/auth/github?next=${encodeURIComponent(currentPage())}`}>
          Sign in with GitHub
        </ButtonLink>
      )}
      {me.auth.access && (
        <ErrorNote>
          Cloudflare Access did not identify you. Check that the Access application covers this hostname.
        </ErrorNote>
      )}
      {me.auth.dev && (
        <div className={styles.form}>
          <Button variant={me.auth.github ? "default" : "primary"} block onClick={continueLocally}>
            Continue as the local developer
          </Button>
        </div>
      )}
      {!me.auth.github && !me.auth.access && !me.auth.dev && (
        <ErrorNote>
          Nobody can sign in yet. Set up GitHub sign-in or Cloudflare Access on this deployment;
          docs/guide/authentication.md in the repository explains how.
        </ErrorNote>
      )}
    </main>
  );
}
