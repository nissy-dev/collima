import styles from "./UpdateNote.module.css";

const TEMPLATE_UPDATE =
  "https://github.com/nissy-dev/collima/blob/main/docs/guide/setup.md#updating-a-deployment";

export function UpdateNote({ available, compact = false }: { available: boolean; compact?: boolean }) {
  if (!available) return null;
  return (
    <p className={compact ? `${styles.note} ${styles.compact}` : styles.note} role="status">
      A newer version of collima is available.{" "}
      <a href={TEMPLATE_UPDATE}>Merge the template into this deployment and push</a> to update it.
    </p>
  );
}
