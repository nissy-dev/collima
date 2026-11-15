import { Link } from "wouter";
import styles from "./Rows.module.css";

/** A bordered list of clickable rows. */
export function Rows({ children }: { children: React.ReactNode }) {
  return <ul className={styles.rows}>{children}</ul>;
}

/** One row: a link when `href` is given, otherwise a button. */
export function Row(props: { href?: string; onClick?: () => void; children: React.ReactNode }) {
  return (
    <li>
      {props.href ? (
        <Link href={props.href} className={styles.row}>
          {props.children}
        </Link>
      ) : (
        <button type="button" className={styles.row} onClick={props.onClick}>
          {props.children}
        </button>
      )}
    </li>
  );
}

/** The flexible part of a row: a title with an optional second line. */
export function RowMain({ title, detail }: { title: React.ReactNode; detail?: React.ReactNode }) {
  return (
    <span className={styles.main}>
      <strong>{title}</strong>
      {detail && <span className={styles.detail}>{detail}</span>}
    </span>
  );
}

export function Thumb({ src }: { src: string | null }) {
  return <span className={styles.thumb}>{src && <img src={src} alt="" loading="lazy" />}</span>;
}
