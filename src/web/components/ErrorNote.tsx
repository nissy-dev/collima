import styles from "./ErrorNote.module.css";

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p className={styles.note} role="alert">
      {children}
    </p>
  );
}
