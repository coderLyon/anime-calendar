import { useState } from "react";
import type { BadgeKey } from "../lib/filters";

const BADGES: BadgeKey[] = ["独播", "SVIP抢先", "限免", "点映", "完结"];

export function FilterChips({
  badges,
  ongoingOnly,
  onChange,
}: {
  badges: ReadonlySet<BadgeKey>;
  ongoingOnly: boolean;
  onChange: (badges: Set<BadgeKey>, ongoingOnly: boolean) => void;
}) {
  // 移动端：徽章筛选器默认收起，只留一个「筛选 N」入口，
  // 避免 6 个 chip 换行成两行、吃掉 100+px 首屏高度。
  const [open, setOpen] = useState(false);
  const activeCount = badges.size + (ongoingOnly ? 1 : 0);

  const toggle = (b: BadgeKey) => {
    const next = new Set(badges);
    if (next.has(b)) next.delete(b);
    else next.add(b);
    onChange(next, ongoingOnly);
  };
  return (
    <div className="filter-chips" aria-label="筛选条件">
      <button
        className={`chip filter-toggle ${activeCount ? "active" : ""}`}
        aria-expanded={open}
        aria-controls="filter-chip-list"
        onClick={() => setOpen((v) => !v)}
      >
        筛选{activeCount ? ` ${activeCount}` : ""}
        <span className="chip-caret" aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      <div id="filter-chip-list" className={`chip-list ${open ? "open" : ""}`}>
        {BADGES.map((b) => (
          <button key={b} className={`chip ${badges.has(b) ? "active" : ""}`} aria-pressed={badges.has(b)} onClick={() => toggle(b)}>
            {b}
          </button>
        ))}
        <button className={`chip ${ongoingOnly ? "active" : ""}`} aria-pressed={ongoingOnly} onClick={() => onChange(new Set(badges), !ongoingOnly)}>
          只看连载
        </button>
        {activeCount ? (
          <button className="chip" onClick={() => onChange(new Set(), false)}>
            清除筛选
          </button>
        ) : null}
      </div>
    </div>
  );
}
