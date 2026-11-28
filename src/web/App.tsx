import { useEffect, useState } from "react";
import { Link, Route, Switch } from "wouter";
import styles from "./App.module.css";
import { api, type Me, SIGNED_OUT_EVENT, useResource } from "./api";
import { Button } from "./components/Button";
import { ErrorNote } from "./components/ErrorNote";
import { Page } from "./components/Page";
import { Lede, Muted } from "./components/Text";
import { UpdateNote } from "./components/UpdateNote";
import { BuildPage } from "./pages/BuildPage";
import { LoginPage } from "./pages/LoginPage";
import { ProjectPage } from "./pages/ProjectPage";
import { DemoProjectsPage, ProjectsPage } from "./pages/ProjectsPage";
import { TokensPage } from "./pages/TokensPage";

function NotFound({ homeLabel }: { homeLabel: string }) {
  return (
    <Page>
      <h1>Page not found</h1>
      <Lede>
        <Link href="/">Go to {homeLabel}</Link>
      </Lede>
    </Page>
  );
}

function DemoApp({ projectIds }: { projectIds: string[] }) {
  return (
    <>
      <header className={styles.topbar}>
        <Link href="/" className={styles.brand}>
          collima
        </Link>
        <span className={styles.spacer} />
        <Muted>Public demo</Muted>
      </header>
      <Switch>
        <Route path="/" component={DemoProjectsPage} />
        <Route path="/projects/:id">
          {(params) =>
            projectIds.includes(params.id) ? (
              <ProjectPage key={params.id} id={params.id} readOnly />
            ) : (
              <NotFound homeLabel="demo" />
            )
          }
        </Route>
        <Route path="/builds/:id">{(params) => <BuildPage key={params.id} id={params.id} readOnly />}</Route>
        <Route>{() => <NotFound homeLabel="demo" />}</Route>
      </Switch>
    </>
  );
}

function TopBar(props: { name: string; canSignOut: boolean; onSignedOut: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const signOut = async () => {
    setError(null);
    try {
      await api("/api/auth/logout", { method: "POST" });
      props.onSignedOut();
    } catch (err) {
      setError(`Could not sign out: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  return (
    <>
      <header className={styles.topbar}>
        <Link href="/" className={styles.brand}>
          collima
        </Link>
        <span className={styles.spacer} />
        <Link href="/tokens">MCP tokens</Link>
        <Muted>{props.name}</Muted>
        {props.canSignOut && (
          <Button variant="quiet" onClick={signOut}>
            Sign out
          </Button>
        )}
      </header>
      {error && (
        <div className={styles.notice}>
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </>
  );
}

function Unavailable({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Page>
      <h1>collima is not available</h1>
      <ErrorNote>{message}</ErrorNote>
      <Button onClick={onRetry}>Try again</Button>
    </Page>
  );
}

export function App() {
  const { data: me, error, reload } = useResource<Me>("/api/me");
  useEffect(() => {
    const onSignedOut = () => void reload();
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, [reload]);
  if (error) return <Unavailable message={error.message} onRetry={reload} />;
  if (!me) return null;
  if (!me.identity) {
    return me.demo.enabled ? (
      <DemoApp projectIds={me.demo.projectIds} />
    ) : (
      <LoginPage me={me} onDone={reload} />
    );
  }

  return (
    <>
      <TopBar name={me.identity.name} canSignOut={me.identity.provider !== "access"} onSignedOut={reload} />
      <UpdateNote available={me.updateAvailable} />
      <Switch>
        <Route path="/" component={ProjectsPage} />
        <Route path="/projects/:id">{(p) => <ProjectPage key={p.id} id={p.id} />}</Route>
        <Route path="/builds/:id">{(p) => <BuildPage key={p.id} id={p.id} />}</Route>
        <Route path="/tokens" component={TokensPage} />
        <Route>{() => <NotFound homeLabel="projects" />}</Route>
      </Switch>
    </>
  );
}
