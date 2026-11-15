import { Fragment } from "react";
import { Link } from "wouter";
import styles from "./Page.module.css";

export function Page({ children }: { children: React.ReactNode }) {
  return <main className={styles.page}>{children}</main>;
}

/** Where this page sits: links to its ancestors. */
export function Crumbs({ items }: { items: { href: string; label: string }[] }) {
  return (
    <nav className={styles.crumbs} aria-label="Breadcrumb">
      {items.map((item, i) => (
        <Fragment key={item.href}>
          {i > 0 && " / "}
          <Link href={item.href}>{item.label}</Link>
        </Fragment>
      ))}
    </nav>
  );
}

/** Page title with an optional status, a line of context, and the page's actions. */
export function PageHead(props: {
  title: React.ReactNode;
  status?: React.ReactNode;
  detail?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className={styles.head}>
      <div>
        <h1 className={styles.title}>
          {props.title} {props.status}
        </h1>
        {props.detail}
      </div>
      {props.actions && <div className={styles.actions}>{props.actions}</div>}
    </div>
  );
}
