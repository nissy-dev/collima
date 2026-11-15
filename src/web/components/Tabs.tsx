import styles from "./Tabs.module.css";

export interface Tab<K extends string> {
  key: K;
  label: string;
  count: number;
}

/** Filter tabs with a count each. */
export function Tabs<K extends string>(props: {
  tabs: Tab<K>[];
  active: K | undefined;
  onSelect: (key: K) => void;
}) {
  if (props.tabs.length === 0) return null;
  return (
    <div className={styles.tabs} role="tablist">
      {props.tabs.map((tab) => (
        <button
          type="button"
          key={tab.key}
          role="tab"
          aria-selected={tab.key === props.active}
          className={styles.tab}
          onClick={() => props.onSelect(tab.key)}
        >
          {tab.label} <span className={styles.count}>{tab.count}</span>
        </button>
      ))}
    </div>
  );
}
