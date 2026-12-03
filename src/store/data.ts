import updates from "../../data/updates.json";
import { SAMPLE_ITEMS } from "../data/items";
import { addDays } from "../lib/date";
import { useEffect, useState } from "react";
import type { AnimeItem } from "../types";

type RawPlatform = { platform?: string; items?: AnimeItem[]; fetchedAt?: string | null; error?: string | null };
const rawUpdates = updates as { generatedAt?: string; platforms?: RawPlatform[] };

/**
 * 单平台数据新鲜度。
 * 关键：generatedAt 是同步任务的运行时间，但某个平台抓取失败时会沿用上次成功快照
 * （fetchedAt 停留在更早时间）。只看 generatedAt 会把「13 天前的优酷数据」显示成
 * 「数据更新于 1 天前」，属于误导性新鲜度。这里按平台记录真实抓取时间。
 */
export interface PlatformFreshness {
  fetchedAt: string | null;
  /** 该平台本次同步是否失败（沿用旧快照） */
  stale: boolean;
  error: string | null;
}

function buildFreshness(): Record<string, PlatformFreshness> {
  const out: Record<string, PlatformFreshness> = {};
  for (const p of rawUpdates.platforms ?? []) {
    if (!p.platform) continue;
    out[p.platform] = {
      fetchedAt: p.fetchedAt ?? null,
      stale: Boolean(p.error),
      error: p.error ?? null,
    };
  }
  return out;
}

export let FRESHNESS = buildFreshness();

/** 陈旧阈值（小时）：超过则视为「数据可能过期」，顶部与工具栏提示 */
export const STALE_HOURS = 36;

/** 返回陈旧平台列表（含平台名与天数），供 UI 提示 */
export function staleList(now = new Date()): { platform: string; days: number }[] {
  const res: { platform: string; days: number }[] = [];
  for (const [k, v] of Object.entries(FRESHNESS)) {
    if (!v.fetchedAt) continue;
    const t = new Date(v.fetchedAt).getTime();
    if (Number.isNaN(t)) continue;
    const hours = (now.getTime() - t) / 3600000;
    if (hours >= STALE_HOURS) res.push({ platform: k, days: Math.floor(hours / 24) });
  }
  return res.sort((a, b) => b.days - a.days);
}

/**
 * 数据源：data/updates.json（npm run sync / Actions 生成，构建时打包）。
 * 若文件缺失或为空（开发环境），回退到示例数据。
 * M5 起支持运行时刷新：CI bot 回写后，「刷新」从 raw.githubusercontent 拉取最新文件，
 * 通过 useDataVersion 订阅让视图重新渲染。
 */
function buildItems(): AnimeItem[] {
  const list: AnimeItem[] = [];
  for (const p of rawUpdates.platforms ?? []) {
    if (p.items?.length) list.push(...p.items);
  }
  return list.length ? list : SAMPLE_ITEMS;
}

export let ITEMS = buildItems();
export let GENERATED_AT: string | null = rawUpdates.generatedAt ?? null;

/** 数据覆盖周（取最小日期所在周的周一） */
function computeWeekStart(): Date {
  const dates = ITEMS.map((i) => i.date).filter(Boolean).sort();
  const base = dates[0] ? new Date(`${dates[0]}T00:00:00`) : new Date();
  return addDays(new Date(base.getFullYear(), base.getMonth(), base.getDate()), -(((base.getDay() + 6) % 7)));
}

export let WEEK_START = computeWeekStart();

const listeners = new Set<() => void>();

/** 数据版本订阅：ITEMS/GENERATED_AT/WEEK_START 更新后触发重渲染 */
export function useDataVersion(): number {
  const [v, setV] = useState(0);
  useEffect(() => {
    const l = () => setV((x) => x + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return v;
}

function emit(): void {
  listeners.forEach((l) => l());
}

function applyRemote(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as { generatedAt?: string; platforms?: RawPlatform[] };
  if (!Array.isArray(d.platforms)) return false;
  const list: AnimeItem[] = [];
  for (const p of d.platforms) {
    if (Array.isArray(p.items)) list.push(...p.items);
  }
  if (!list.length) return false;
  ITEMS = list;
  GENERATED_AT = d.generatedAt ?? GENERATED_AT;
  WEEK_START = computeWeekStart();
  // 远端刷新同样要更新各平台新鲜度，否则顶部提示会停留在构建时状态
  const fresh: Record<string, PlatformFreshness> = {};
  for (const p of d.platforms) {
    if (!p.platform) continue;
    fresh[p.platform] = {
      fetchedAt: p.fetchedAt ?? null,
      stale: Boolean(p.error),
      error: p.error ?? null,
    };
  }
  FRESHNESS = fresh;
  emit();
  return true;
}

/**
 * 真实刷新：优先 raw.githubusercontent（CI bot 回写后的最新数据），
 * 失败回退 jsDelivr 镜像；都失败则保留构建时数据并返回 false。
 */
export async function refreshFromRemote(): Promise<boolean> {
  const ts = Date.now();
  const urls = [
    `https://raw.githubusercontent.com/coderLyon/anime-calendar/main/data/updates.json?ts=${ts}`,
    `https://cdn.jsdelivr.net/gh/coderLyon/anime-calendar@main/data/updates.json?ts=${ts}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      if (applyRemote(await res.json())) return true;
    } catch {
      /* 尝试下一个源 */
    }
  }
  return false;
}

export function today(): Date {
  return new Date();
}

export const TODAY = today();
