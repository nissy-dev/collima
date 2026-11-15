import { cx } from "./cx";
import styles from "./Text.module.css";

export function Muted({
  as: Tag = "span",
  numeric,
  small,
  children,
}: {
  as?: "span" | "p";
  numeric?: boolean;
  small?: boolean;
  children: React.ReactNode;
}) {
  return <Tag className={cx(styles.muted, numeric && styles.numeric, small && styles.small)}>{children}</Tag>;
}

export function Lede({ children }: { children: React.ReactNode }) {
  return <p className={styles.lede}>{children}</p>;
}
