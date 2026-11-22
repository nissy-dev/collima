import { useState } from "react";
import { Link } from "wouter";
import styles from "./Rows.module.css";

export function Rows({ children }: { children: React.ReactNode }) {
  return <ul className={styles.rows}>{children}</ul>;
}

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

export function RowMain({ title, detail }: { title: React.ReactNode; detail?: React.ReactNode }) {
  return (
    <span className={styles.main}>
      <strong>{title}</strong>
      {detail && <span className={styles.detail}>{detail}</span>}
    </span>
  );
}

export function Thumb({ src }: { src: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className={styles.thumb}>
      {src && src !== failed && <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} />}
    </span>
  );
}
