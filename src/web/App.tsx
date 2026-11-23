import { useEffect } from "react";
import { Link, Route, Switch } from "wouter";
import styles from "./App.module.css";
import { api, type Me, SIGNED_OUT_EVENT, useResource } from "./api";
import { Button } from "./components/Button";
import { Page } from "./components/Page";
import { Lede, Muted } from "./components/Text";
import { UpdateNote } from "./components/UpdateNote";
import { BuildPage } from "./pages/BuildPage";
import { LoginPage } from "./pages/LoginPage";
import { ProjectPage } from "./pages/ProjectPage";
import { ProjectsPage } from "./pages/ProjectsPage";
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

function DemoApp({ projectId }: { projectId: string }) {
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
        <Route path="/">{() => <ProjectPage id={projectId} readOnly />}</Route>
        <Route path="/projects/:id">
          {(params) =>
            params.id === projectId ? <ProjectPage id={projectId} readOnly /> : <NotFound homeLabel="demo" />
          }
        </Route>
        <Route path="/builds/:id">{(params) => <BuildPage key={params.id} id={params.id} readOnly />}</Route>
        <Route>{() => <NotFound homeLabel="demo" />}</Route>
      </Switch>
    </>
  );
}

export function App() {
  const { data: me, reload } = useResource<Me>("/api/me");
  useEffect(() => {
    const onSignedOut = () => void reload();
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, [reload]);
  if (!me) return null;
  if (!me.identity) {
    return me.demo.enabled ? (
      <DemoApp projectId={me.demo.projectId} />
    ) : (
      <LoginPage me={me} onDone={reload} />
    );
  }

  const signOut = async () => {
    await api("/api/auth/logout", { method: "POST" });
    reload();
  };

  return (
    <>
      <header className={styles.topbar}>
        <Link href="/" className={styles.brand}>
          collima
        </Link>
        <span className={styles.spacer} />
        <Link href="/tokens">MCP tokens</Link>
        <Muted>{me.identity.name}</Muted>
        {me.identity.provider !== "access" && (
          <Button variant="quiet" onClick={signOut}>
            Sign out
          </Button>
        )}
      </header>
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
