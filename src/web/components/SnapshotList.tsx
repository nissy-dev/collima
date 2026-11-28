import { useMemo, useState } from "react";
import type { Snapshot } from "../api";
import { groupByTitle, type ListItem, listItems } from "../snapshot-search";
import { snapshotSize } from "../snapshot-size";
import { SnapshotChip } from "./Chip";
import { RowMain, Thumb } from "./Rows";
import styles from "./SnapshotList.module.css";
import { Muted } from "./Text";
import { VirtualList } from "./VirtualList";

const GROUP_HEIGHT = 41;
const ROW_HEIGHT = 81;

const itemHeight = (item: ListItem) => (item.kind === "group" ? GROUP_HEIGHT : ROW_HEIGHT);
const itemKey = (item: ListItem) =>
  item.kind === "group" ? `group:${item.title}` : `snapshot:${item.snapshot.id}`;

export function SnapshotList(props: {
  snapshots: Snapshot[];
  thumbUrl: (snapshot: Snapshot) => string | null;
  onOpen: (snapshot: Snapshot) => void;
}) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const items = useMemo(() => listItems(groupByTitle(props.snapshots), folded), [props.snapshots, folded]);
  const toggle = (title: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(title)) next.add(title);
      return next;
    });

  return (
    <VirtualList
      items={items}
      label="Snapshots"
      height={itemHeight}
      itemKey={itemKey}
      render={(item) =>
        item.kind === "group" ? (
          <button
            type="button"
            className={styles.group}
            aria-expanded={!item.folded}
            onClick={() => toggle(item.title)}
          >
            <span className={styles.chevron} aria-hidden="true">
              {item.folded ? "▸" : "▾"}
            </span>
            <strong className={styles.title}>{item.title}</strong>
            <Muted numeric>{item.count}</Muted>
          </button>
        ) : (
          <button type="button" className={styles.row} onClick={() => props.onOpen(item.snapshot)}>
            <Thumb src={props.thumbUrl(item.snapshot)} />
            <RowMain title={item.snapshot.name} />
            <Muted numeric>{snapshotSize(item.snapshot)}</Muted>
            <SnapshotChip snapshot={item.snapshot} />
          </button>
        )
      }
    />
  );
}
