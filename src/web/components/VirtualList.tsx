import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { itemOffsets, type Range, visibleRange } from "../virtual";
import styles from "./VirtualList.module.css";

const OVERSCAN = 8;
const FIRST_RENDER_COUNT = 30;

export function VirtualList<T>(props: {
  items: T[];
  label: string;
  height: (item: T) => number;
  itemKey: (item: T) => string;
  render: (item: T) => React.ReactNode;
}) {
  const { items, height } = props;
  const ref = useRef<HTMLUListElement>(null);
  const offsets = useMemo(() => itemOffsets(items.map(height)), [items, height]);
  const [range, setRange] = useState<Range>({ start: 0, end: Math.min(items.length, FIRST_RENDER_COUNT) });

  useLayoutEffect(() => {
    const update = () => {
      const top = ref.current ? -ref.current.getBoundingClientRect().top : 0;
      const next = visibleRange(offsets, top, window.innerHeight, OVERSCAN);
      setRange((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
    };
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [offsets]);

  if (items.length === 0) return null;
  return (
    <ul ref={ref} className={styles.list} aria-label={props.label} style={{ height: offsets.at(-1) }}>
      {items.slice(range.start, range.end).map((item, i) => (
        <li
          key={props.itemKey(item)}
          className={styles.item}
          style={{ top: offsets[range.start + i], height: height(item) }}
        >
          {props.render(item)}
        </li>
      ))}
    </ul>
  );
}
