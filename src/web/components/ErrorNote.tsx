import styles from "./ErrorNote.module.css";

/** Says what went wrong and, where possible, what to do about it. */
export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p className={styles.note} role="alert">
      {children}
    </p>
  );
}
