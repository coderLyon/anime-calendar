import { describe, expect, it } from "vitest";
import { extendNextWeek } from "../scripts/sync.mjs";

const make = (over: Record<string, unknown> = {}) => ({
  id: "tencent-abc-2026-11-30",
  platform: "tencent",
  title: "傲风",
  poster: "https://example.com/p.jpg",
  episode: "第06集",
  updateTime: "10:00",
  date: "2026-11-30",
  weekday: 1,
  svip: false,
  url: "https://v.qq.com/x/cover/abc.html",
  duration: 1084,
  ...over,
});

describe("extendNextWeek 下周排期预测", () => {
  it("未完结条目生成一条 +7 天的预计条目，集数 +1", () => {
    const warnings: string[] = [];
    const out = extendNextWeek([make()], warnings);
    expect(out).toHaveLength(2);
    const pred = out.find((i) => i.predicted);
    expect(pred).toBeTruthy();
    expect(pred.date).toBe("2026-12-07");
    expect(pred.episode).toBe("第7集");
    expect(pred.id).toBe("tencent-abc-2026-11-30-pred");
    expect(warnings.join()).toContain("已生成下周预计排期 1 条");
  });

  it("已完结条目不生成预测，并标记 finished", () => {
    const warnings: string[] = [];
    const out = extendNextWeek([make({ episode: "第14集", badge: "大结局" })], warnings);
    expect(out).toHaveLength(1);
    expect(out[0].finished).toBe(true);
    expect(out.some((i) => i.predicted)).toBe(false);
    expect(warnings.join()).toContain("已完结");
  });

  it("幂等：输入已含 predicted 条目时不再二次推导（防 -pred-pred）", () => {
    const warnings: string[] = [];
    const first = extendNextWeek([make()], warnings);
    expect(first).toHaveLength(2);

    // 模拟回退路径：把上次输出（含预测条目）再喂一遍
    const second = extendNextWeek(first, []);
    expect(second).toHaveLength(2);
    // 不允许出现任何 -pred-pred 的 id
    expect(second.every((i) => !String(i.id).includes("-pred-pred"))).toBe(true);
    // 预测条目不得被再往后推 7 天
    const preds = second.filter((i) => i.predicted);
    expect(preds).toHaveLength(1);
    expect(preds[0].date).toBe("2026-12-07");
  });

  it("幂等：多轮回退不会累积预测条目", () => {
    let items = extendNextWeek([make()], []);
    for (let i = 0; i < 5; i++) items = extendNextWeek(items, []);
    expect(items).toHaveLength(2);
    expect(items.filter((i) => i.predicted)).toHaveLength(1);
  });

  it("集数解析不把「第2季」当成集数", () => {
    const out = extendNextWeek([make({ title: "某番 第2季", episode: "第06集" })], []);
    const pred = out.find((i) => i.predicted);
    expect(pred.episode).toBe("第7集");
  });
});
