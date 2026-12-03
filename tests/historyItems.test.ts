import { describe, expect, it } from "vitest";
import { historyItemsFor } from "../src/lib/items";
import type { AnimeItem } from "../src/types";

const item = (over: Partial<AnimeItem>): AnimeItem => ({
  id: "x",
  platform: "bili",
  title: "示例",
  episode: "第1话",
  updateTime: "10:00",
  date: "2026-11-25",
  weekday: 3,
  svip: false,
  ...over,
});

const hist = {
  weeks: [
    {
      weekStart: "2026-11-23",
      items: [
        item({ id: "a", date: "2026-11-25", platform: "bili" }),
        item({ id: "b", date: "2026-11-25", platform: "iqiyi" }),
        item({ id: "c", date: "2026-11-26", platform: "bili" }),
      ],
    },
  ],
};

describe("历史周取数（多周导航）", () => {
  it("命中指定周与日期，返回该日条目", () => {
    const out = historyItemsFor(hist, "2026-11-23", "2026-11-25", "all");
    expect(out.map((i) => i.id)).toEqual(["a", "b"]);
  });

  it("按平台过滤", () => {
    const out = historyItemsFor(hist, "2026-11-23", "2026-11-25", "bili");
    expect(out.map((i) => i.id)).toEqual(["a"]);
  });

  it("周不存在时返回空数组（触发空态说明）", () => {
    expect(historyItemsFor(hist, "2026-10-05", "2026-10-07", "all")).toEqual([]);
  });

  it("hist 为 null（尚未加载完成）时返回空数组且不抛错", () => {
    expect(historyItemsFor(null, "2026-11-23", "2026-11-25", "all")).toEqual([]);
  });

  it("日期不匹配返回空数组", () => {
    expect(historyItemsFor(hist, "2026-11-23", "2026-11-30", "all")).toEqual([]);
  });
});
