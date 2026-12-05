import { useCallback, useState } from "react";
import type { CSSProperties } from "react";

// Keep in step with the gap of .stage-grid.
const GAP = 12;
const MAX_WIDTH = 440;
const MAX_HEIGHT = 330;

/**
 * Equal-sized call tiles, stacked in pairs. On a wide screen five people make
 * two stacks of two and one tile centred on the right; on a tall screen the
 * same pattern is turned on its side.
 */
export function useTileLayout(count: number) {
  const [area, setArea] = useState({ width: 0, height: 0 });

  // A callback ref, because the grid is removed while the call is minimized.
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setArea({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const wide = area.width >= area.height;
  const stack = count <= 2 ? 1 : 2;
  const lines = Math.max(1, Math.ceil(count / stack));
  // Two people sit side by side on a wide screen and on top of each other on a tall one.
  const columns = wide ? lines : stack;
  const rows = wide ? stack : lines;

  const cellWidth = Math.max(0, (area.width - GAP * (columns - 1)) / columns);
  const cellHeight = Math.max(0, (area.height - GAP * (rows - 1)) / rows);
  let width = Math.min(cellWidth, MAX_WIDTH);
  const height = Math.floor(Math.min(cellHeight, MAX_HEIGHT, width * 1.25));
  width = Math.floor(Math.min(width, height * 1.5));

  const gridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${columns}, ${width}px)`,
    gridTemplateRows: `repeat(${rows}, ${height}px)`,
    gridAutoFlow: wide ? "column" : "row",
  };

  // An odd one out is centred across the space of the pair it would have had.
  const tileStyle = (index: number): CSSProperties => {
    const alone = stack === 2 && count % 2 === 1 && index === count - 1;
    const size = { width, height };
    if (!alone) {
      return size;
    }
    return wide
      ? { ...size, gridRow: "1 / span 2", alignSelf: "center" }
      : { ...size, gridColumn: "1 / span 2", justifySelf: "center" };
  };

  const avatarSize = Math.round(Math.max(40, Math.min(88, Math.min(width, height) * 0.4)));

  return { ref, gridStyle, tileStyle, avatarSize };
}
