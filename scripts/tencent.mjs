/**
 * 腾讯视频动漫周更抓取（Playwright，计划 §3.3）
 * 入口：https://v.qq.com/channel/cartoon，「每日更新」banner 内 7 个星期 tab + banner-card。
 * Chromium 不可用时降级 SSR（mzTitle/coverPic，无集数无日期，仅兜底）。
 */
import { chromium } from "playwright";
import { CONTENT_BLOCKLIST, createCache, normUrl } from "./shared.mjs";

export const PLATFORM = "tencent";
export const LABEL = "腾讯视频";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const BADGE_RE = /(限免|独播|上新|结局点映|大结局|高清修复|超前点映)/g;
const EP_RE = /更新至\s*([0-9]+|[一二三四五六七八九十百千]+|Ⅱ[0-9]+)\s*(集|话)|全\s*([0-9]+)\s*(集)|(大结局|完结)/;
const EP_LIST_URL =
  "https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2&vversion_name=8.2.96";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WK = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 末: 6 };
const fmt = (h, min) => `${String(h).padStart(2, "0")}:${String(min ?? 0).padStart(2, "0")}`;

/** 解析卡片底部更新规则 → [{days:Set<1..7>, h, min}]（「每周一、五10:00更新」/「每周二18点抢先看」/「每日0点更新」） */
function timeCandidates(t) {
  const out = [];
  for (const m of t.matchAll(/每?周([一二三四五六日天末])([^。；;0-9]{0,6}?)(\d{1,2})[:：点](\d{2})?/g)) {
    const days = new Set([WK[m[1]]]);
    for (const ch of m[2]) { const w = WK[ch]; if (w) days.add(w); }
    out.push({ days, h: Number(m[3]), min: m[4] ? Number(m[4]) : 0 });
  }
  for (const m of t.matchAll(/每[日天][^。；;0-9]{0,14}?(\d{1,2})[:：点](\d{2})?/g)) {
    out.push({ days: new Set([1, 2, 3, 4, 5, 6, 7]), h: Number(m[1]), min: m[2] ? Number(m[2]) : 0 });
  }
  return out;
}

/** 取与卡片星期匹配的时间；无匹配时退回文案首个时间 */
function timeOf(t, weekday) {
  const hit = timeCandidates(t).find((c) => c.days.has(weekday));
  if (hit) return fmt(hit.h, hit.min);
  const m = t.match(/([01]?\d|2[0-3])[:：点](\d{2})?/);
  return m ? fmt(Number(m[1]), m[2] ? Number(m[2]) : 0) : "";
}

/**
 * 识别 SVIP 抢先档期：找出与「SVIP/抢先」同句的（星期, 时间）组合；
 * 一句话里同时出现 VIP 与 SVIP 档期时，取时间更晚者（SVIP 抢先档通常晚于 VIP 常规档，如 18:00 vs 10:00）。
 * 返回 { day, h, min } 或 null（无法识别时由调用方回退为文案含 SVIP 即判定）。
 */
export function svipSlotOf(t) {
  if (!/SVIP/.test(t)) return null;
  let best = null;
  for (const m of t.matchAll(/每?周([一二三四五六日天末])([^。；;0-9]{0,6}?)(\d{1,2})[:：点](\d{2})?/g)) {
    const day = WK[m[1]];
    const h = Number(m[3]);
    const min = m[4] ? Number(m[4]) : 0;
    const clauseStart = Math.max(t.lastIndexOf("。", m.index), t.lastIndexOf("；", m.index), t.lastIndexOf(";", m.index)) + 1;
    const clause = t.slice(clauseStart, m.index + m[0].length);
    if (!/SVIP|抢先/.test(clause)) continue;
    const time = h * 60 + min;
    if (!best || time > best.time) best = { day, h, min, time };
  }
  return best;
}

export async function scrape({ fetchLimit = 40, log = () => {} } = {}) {
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1400 }, userAgent: UA });
    await page.goto("https://v.qq.com/channel/cartoon", { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(5000);

    const banner = page.locator(".video-banner").filter({ hasText: "每日更新" }).first();
    if (!(await banner.count())) throw new Error("页面结构变化：未找到「每日更新」banner");

    const allTabs = banner.locator(".video-banner__tabname--schedule");
    const tabCount = await allTabs.count();
    if (!tabCount) throw new Error("页面结构变化：未找到星期 tab");

    const items = [];
    const seen = new Set();
    for (let i = 0; i < tabCount; i++) {
      const tab = allTabs.nth(i);
      const insideFake = await tab.evaluate((el) => !!el.closest("#fakeTab"));
      if (insideFake) continue;
      const params = decodeURIComponent((await tab.getAttribute("dt-params")) ?? "");
      const weekMatch = params.match(/week=(\d{8})/);
      const week = weekMatch?.[1];
      if (!week) continue;
      const date = `${week.slice(0, 4)}-${week.slice(4, 6)}-${week.slice(6, 8)}`;
      const weekday = ((new Date(date).getDay() + 6) % 7) + 1;
      await tab.click();
      await page.waitForTimeout(2200);
      // 卡片懒加载：首读为空时重试
      let cardCount = await banner.locator(".banner-card--web").count();
      if (!cardCount) {
        await page.waitForTimeout(2500);
        cardCount = await banner.locator(".banner-card--web").count();
      }
      if (!cardCount) {
        log(`星期 ${date} 卡片未加载，跳过该日`);
        continue;
      }
      const cards = await banner.locator(".banner-card--web").evaluateAll((els, cfg) => {
        const EP_RE = new RegExp(cfg.epRe);
        const linkRe = /link=([^&]+)/;
        const cidRe = /(?:^|&)cid=([^&]+)/;
        const vidRe = /(?:^|&)vid=([^&]+)/;
        // 卡片下方更新规则：取「标题之后、'追' 之前」含「每周」的片段
        const ruleOf = (t, title) => {
          const i = t.indexOf(title);
          if (i < 0) return null;
          const after = t.slice(i + title.length);
          const j = after.indexOf("追");
          const seg = (j >= 0 ? after.slice(0, j) : after).trim();
          const t2 = seg.indexOf(title);
          const rule = (t2 > 0 ? seg.slice(0, t2) : seg).trim();
          return /每周/.test(rule) ? rule.slice(0, 100) : null;
        };
        return els.map((c) => {
          const paramsEl = c.querySelector(".banner-card__poster-container");
          const params = paramsEl?.getAttribute("dt-params") ?? c.getAttribute("dt-params") ?? "";
          const title = c.querySelector(".banner-card__title")?.getAttribute("title")
            ?? c.querySelector(".banner-card__title")?.textContent?.trim()
            ?? "";
          const text = (c.textContent ?? "").replace(/\s+/g, " ");
          const rule = ruleOf(text, title);
          const epMatch = text.match(EP_RE);
          const linkMatch = params.match(linkRe);
          return {
            cid: params.match(cidRe)?.[1] ?? null,
            vid: params.match(vidRe)?.[1] ?? null,
            title: String(title).trim(),
            rule,
            poster: linkMatch ? decodeURIComponent(linkMatch[1]).replace(/^http:/, "https:") : null,
            episode: epMatch
              ? epMatch[1] && epMatch[2]
                ? `第${epMatch[1]}${epMatch[2]}`
                : epMatch[3] && epMatch[4]
                  ? `第${epMatch[3]}${epMatch[4]}`
                  : epMatch[5] ?? "更新"
              : null,
            // 「全X集」文案 = 已完结总集数（如「全234集」）；连载中剧集平台未公开计划总集数
            total: epMatch && epMatch[3] && epMatch[4] ? Number(epMatch[3]) : null,
            text,
          };
        });
      }, { epRe: EP_RE.source });
      for (const c of cards) {
        if (!c.cid || !c.title) continue;
        const dedupKey = `${date}:${c.cid}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        // 规则解析回到 Node 侧：浏览器回调内无法访问模块作用域函数
        const svipSlot = svipSlotOf(c.text);
        const svip = svipSlot ? svipSlot.day === weekday : c.text.includes("SVIP");
        items.push({
          id: `tencent-${c.cid}-${date}`,
          platform: PLATFORM,
          title: c.title,
          rule: c.rule,
          poster: c.poster,
          episode: c.episode ?? "",
          total: c.total ?? null,
          updateTime: svipSlot && svipSlot.day === weekday ? fmt(svipSlot.h, svipSlot.min) : timeOf(c.text, weekday),
          date,
          weekday,
          svip,
          // 一律走封面页解析最新正片：卡片 dt-params 的 vid 可能是预告/花絮，不能作为直达链接
          url: `https://v.qq.com/x/cover/${c.cid}.html`,
          badge: (() => {
            const ms = [...c.text.matchAll(BADGE_RE)].map((m) => m[1]);
            return ms.length ? [...new Set(ms)].join("、") : null;
          })(),
          duration: null,
        });
      }
    }
    if (!items.length) throw new Error("未解析到任何周更卡片");

    const deduped = dedupPipeline(items, log);
    // 接口优先解析最新集，顺带回填时长/总集数，避免 enrich 再请求一遍同一批 cid
    const apiMeta = await resolveLatestVideos(deduped, browser, { fetchLimit, log });
    await enrichTencentDurations(deduped, { log, apiMeta });
    return { platform: PLATFORM, label: LABEL, items: deduped, fetchedAt: new Date().toISOString(), warnings: [] };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function launchBrowser() {
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    return await chromium.launch({ headless: true });
  }
}

/** 去重管线（顺序固定，计划 §3.3） */
function dedupPipeline(items, log) {
  let out = [...items];
  out = dedupAdjacentSvipEarly(out, log);
  out = dedupFinaleEarlyRelease(out, log);
  out = dedupMonSunSameWeek(out, log);
  return out;
}

/**
 * 相邻两天同标题同集去重：
 * - 仅当卡片规则文案涉及 SVIP（如「SVIP抢先看 / SVIP权益加码 / SVIP会员每周X抢先」）时，
 *   判定为 SVIP 抢先 + 常规更新重复，留早（SVIP 日）删晚（常规日）。
 * - 多日更新剧（如「每周四、五、六、日各更新1集」）的卡片集数文案在周末可能不刷新，
 *   出现相邻日同集数，但并无 SVIP —— 不能按抢先去重删除，否则会过度过滤。
 */
function dedupAdjacentSvipEarly(items, log) {
  const groups = groupBy(items, (i) => `${i.title}:${i.episode}`);
  const remove = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const sorted = [...g].sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      const diff = dayDiff(prev.date, cur.date);
      if (diff === 1 && (prev.svip || cur.svip)) remove.add(cur);
    }
  }
  if (remove.size) log(`SVIP 抢先相邻去重：移除 ${remove.size} 条`);
  return items.filter((i) => !remove.has(i));
}

/** 结局点映只留首日 */
function dedupFinaleEarlyRelease(items, log) {
  const groups = groupBy(items, (i) => `${i.title}:${i.episode}`);
  const remove = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const finale = g.filter((i) => i.badge === "结局点映");
    if (!finale.length) continue;
    const first = [...g].sort((a, b) => a.date.localeCompare(b.date))[0];
    for (const other of g) if (other !== first) remove.add(other);
  }
  if (remove.size) log(`结局点映去重：保留首日，移除 ${remove.size} 条`);
  return items.filter((i) => !remove.has(i));
}

/** 同周周一 + 周日同集留周日：仅当涉及 SVIP（周日为 SVIP 抢先日、周一为常规更新）时生效 */
function dedupMonSunSameWeek(items, log) {
  const groups = groupBy(items, (i) => `${i.title}:${i.episode}`);
  const remove = new Set();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const byDate = new Map(g.map((i) => [i.date, i]));
    for (const [date, it] of byDate) {
      const d = new Date(date);
      if (d.getDay() === 1) {
        // 周一：检查同周周日
        const sunday = new Date(d);
        sunday.setDate(d.getDate() + 6);
        const sundayKey = toYmd(sunday);
        if (byDate.has(sundayKey) && (it.svip || byDate.get(sundayKey).svip)) remove.add(it);
      }
    }
  }
  if (remove.size) log(`周一+周日去重：保留周日，移除 ${remove.size} 条`);
  return items.filter((i) => !remove.has(i));
}

/**
 * 最新正剧集 URL 解析。
 *
 * 策略：**分集接口（GetPageData）优先，浏览器点击兜底**。
 * 2026-12 实测：接口单次约 100~200ms 且同时返回 vid 与 duration；
 * 原实现逐条开浏览器页面点击分集列表，单部约 10s，40 部即 ~400s，
 * 超过平台 480s 硬超时并导致整份腾讯数据丢失（线上表现为持续回退旧快照）。
 * 接口取不到 vid 时才退回浏览器，避免慢路径吞掉时间预算。
 */
async function resolveLatestVideos(items, browser, { fetchLimit, log }) {
  const cache = createCache();
  const cidOf = (i) => i.id.split("-")[1];
  const uniq = [...new Map(items.filter((i) => /\/x\/cover\//.test(i.url)).map((i) => [cidOf(i), i])).values()];
  let fetched = 0;
  const needBrowser = [];
  // cid → { byEp: Map<集数, 时长>, maxEp, minEp }：接口已取到的分集元数据
  const meta = new Map();
  for (const it of uniq) {
    if (fetched >= fetchLimit) break;
    const cid = cidOf(it);
    if (cache.get(cid) !== undefined) continue;
    fetched++;
    try {
      // API 优先：按卡片集数精确匹配，否则取最新正片
      const list = await fetchEpisodeList(cid, "");
      const real = list.filter((x) => !x.extra && x.epNum > 0);
      const target = epNumOf(it.episode);
      const hit = target != null ? real.find((x) => x.epNum === target) : null;
      const pick = hit ?? (real.length ? real.reduce((a, b) => (b.epNum > a.epNum ? b : a)) : null);
      if (pick?.vid) {
        cache.set(cid, pick.vid);
        it.url = `https://v.qq.com/x/page/${pick.vid}.html`;
        // 顺带缓存该 cid 的「集数 → 时长/最大集数」，供 enrichTencentDurations 复用，
        // 避免对同一 cid 重复请求一次接口
        if (!meta.has(cid)) {
          meta.set(cid, {
            byEp: new Map(real.map((x) => [x.epNum, x.duration])),
            maxEp: real.length ? real.reduce((a, b) => (b.epNum > a.epNum ? b : a)).epNum : 0,
            minEp: real.length ? real.reduce((a, b) => (b.epNum < a.epNum ? b : a)).epNum : 0,
          });
        }
        continue;
      }
      cache.set(cid, null);
      needBrowser.push(it);
    } catch (err) {
      cache.set(cid, null);
      needBrowser.push(it);
      log(`最新集接口解析失败 ${it.title}: ${err.message}`);
    }
    // 接口请求间隔极小即可（实测 100~200ms 响应，无风控）
    await sleep(150);
  }
  // 浏览器兜底：仅处理接口未命中的少数条目
  if (needBrowser.length) {
    log(`最新集接口未命中 ${needBrowser.length} 部，转浏览器兜底…`);
    for (const it of needBrowser) {
      const cid = cidOf(it);
      try {
        const vid = await extractLatestVid(browser, cid, epNumOf(it.episode), log);
        cache.set(cid, vid);
        if (vid) it.url = `https://v.qq.com/x/page/${vid}.html`;
      } catch (err) {
        log(`最新集浏览器兜底失败 ${it.title}: ${err.message}`);
      }
    }
  }
  for (const it of items) {
    const cid = cidOf(it);
    const vid = cache.get(cid);
    if (vid) it.url = `https://v.qq.com/x/page/${vid}.html`;
  }
  return meta;
}

/** 剧集文案 → 集数（「第234集 / 14集全 / Ⅱ-3」取首个数字；无法解析返回 null） */
function epNumOf(episode) {
  const m = String(episode ?? "").match(/(\d+)/);
  return m ? Number(m[1]) : null;
}

/**
 * 通过分集列表「点击」解析最新正片 vid：
 * 1) 封面页匿名访问默认 302 到第 1 集，因此不读落地重定向；
 * 2) 滚动到选集模块，切到最后一个数字分页区间（如 211-235）；
 * 3) 在 `.episode-item` / `.video-item` 中筛掉「预告/小课堂/发布会/片花/花絮/幕后/访谈/见面会/先导/抢先看」
 *    及非数字条目（如「巴巴塔宇宙小课堂01」「反派受害者联盟01」这类列表末尾的非正剧）；
 * 4) 优先点击与卡片集数一致的条目，否则点击最大集数条目，读 SPA 落地 URL 中的 vid。
 */
export async function extractLatestVid(browser, cid, targetEp, log) {
  const page = await browser.newPage({ userAgent: UA });
  try {
    await page.goto(`https://v.qq.com/x/cover/${cid}.html`, { waitUntil: "domcontentloaded", timeout: 35000 });
    await page.waitForSelector(".episode-module-container", { timeout: 12000 }).catch(() => {});
    await page.evaluate(() => {
      const el = [...document.querySelectorAll("div, section, ul")].find((e) => /episode-module/.test((e.className ?? "").toString()));
      if (el) el.scrollIntoView({ block: "center" });
    });
    await page.waitForTimeout(800);
    // 切到最后一个数字分页区间（无分页则跳过）
    const hasRange = await page.evaluate(() => {
      const els = [...document.querySelectorAll("div, span, a, button, li")].filter((e) => /^\d+-\d+$/.test((e.textContent ?? "").trim()));
      const last = els[els.length - 1];
      if (last) last.click();
      return !!last;
    });
    if (hasRange) await page.waitForTimeout(2000);
    // 长剧（如名侦探柯南 1269 集）的分集列表为异步渲染：等待「第N话」或纯数字条目出现
    await page
      .waitForFunction(() => {
        const items = [...document.querySelectorAll(".episode-item, .video-item.video-item-wrapper")];
        return items.some((el) => {
          const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
          return /^(?:第)?\d+/.test(t) || /第\s*\d+\s*(?:集|话)/.test(t);
        });
      }, { timeout: 8000 })
      .catch(() => {});
    // 挑选目标条目（优先卡片集数，其次最大集数）并点击
    const picked = await page.evaluate(
      ({ target, blocked }) => {
        const items = [...document.querySelectorAll(".episode-item, .video-item.video-item-wrapper")]
          .map((el) => {
            const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
            const m1 = /^(?:第)?(\d+)(.{0,4})$/.exec(text);
            const m2 = text.match(/第\s*(\d+)\s*(?:集|话)/);
            const n = m1 ? Number(m1[1]) : m2 ? Number(m2[1]) : null;
            const bad =
              blocked.some((k) => text.includes(k)) || /剧场版|特别篇|合集篇|全\s*\d+\s*集/.test(text);
            return { el, text, n, bad };
          })
          .filter((x) => x.n != null && !x.bad);
        const hit = target != null ? items.find((x) => x.n === target) : null;
        const pick = hit ?? items.sort((a, b) => b.n - a.n)[0];
        if (pick) pick.el.click();
        return pick ? { text: pick.text.slice(0, 40), n: pick.n, target: !!hit } : null;
      },
      { target: targetEp, blocked: CONTENT_BLOCKLIST },
    );
    if (!picked) {
      log(`分集列表无可点击正片（cid=${cid}）`);
      return null;
    }
    await page
      .waitForFunction((c) => /\/x\/cover\/[^/]+\/[a-z0-9]+\.html/.test(location.href), cid, { timeout: 10000 })
      .catch(() => {});
    const m = page.url().match(/\/x\/cover\/[^/]+\/([a-z0-9]+)\.html/);
    if (!m) {
      // 已选中当前集（如全集第 1 集）时 URL 不变：再等一次后放弃
      await page.waitForTimeout(2000);
      const m2 = page.url().match(/\/x\/cover\/[^/]+\/([a-z0-9]+)\.html/);
      return m2 ? m2[1] : null;
    }
    return m[1];
  } finally {
    await page.close().catch(() => {});
  }
}

function groupBy(items, keyFn) {
  const map = new Map();
  for (const it of items) {
    const k = keyFn(it);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(it);
  }
  return map;
}

function dayDiff(a, b) {
  return Math.round((new Date(b) - new Date(a)) / 86400000);
}

function toYmd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 解析 GetPageData（vsite_episode_list）响应 → 每集时长列表。
 * 字段：item_id=vid、play_title「无上神帝 第601话」、union_title「无上神帝_601」、duration=秒。
 */
export function parseEpisodeList(text) {
  const out = [];
  try {
    const json = JSON.parse(text);
    for (const mod of json?.data?.module_list_datas ?? []) {
      for (const md of mod?.module_datas ?? []) {
        for (const it of md?.item_data_lists?.item_datas ?? []) {
          const p = it?.item_params ?? {};
          if (!it.item_id || p.duration == null || String(p.duration).trim() === "") continue;
          const playTitle = String(p.play_title ?? "");
          const unionTitle = String(p.union_title ?? "");
          // 注意「斩神之凡尘神域 第2季 第08话」：必须匹配带「集/话」后缀的集数，避免把季号当集数
          const epNum = Number(playTitle.match(/第\s*(\d+)\s*[集话]/)?.[1] ?? unionTitle.match(/_(\d+)\s*$/)?.[1] ?? -1);
          out.push({
            vid: it.item_id,
            title: playTitle || unionTitle,
            epNum,
            duration: Number(p.duration),
            extra: /预告|片花|彩蛋|花絮|采访|抢先看|先导/.test(`${playTitle} ${unionTitle}`),
          });
        }
      }
    }
  } catch {
    /* 解析失败返回空列表 */
  }
  return out;
}

async function fetchEpisodeList(cid, vid) {
  const res = await fetch(EP_LIST_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://v.qq.com",
      referer: "https://v.qq.com/",
      "user-agent": UA,
    },
    body: JSON.stringify({
      has_cache: 1,
      page_params: {
        req_from: "web_vsite",
        page_id: "vsite_episode_list",
        page_type: "detail_operation",
        id_type: "1",
        page_size: "",
        cid,
        vid,
        lid: "",
        page_num: "",
        page_context: "",
        detail_page_type: "1",
      },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`GetPageData HTTP ${res.status}`);
  return parseEpisodeList(await res.text());
}

/**
 * 腾讯时长富集：GetPageData 分集接口返回每集秒级 duration。
 * 按条目集数匹配（如第601集 ↔ 第601话），匹配不到回退「非花絮/预告的最新集」；
 * 同 cid 复用一次请求，请求间隔 300ms，失败仅告警不影响发布。
 */
async function enrichTencentDurations(items, { fetchLimit = 60, log = () => {}, apiMeta = new Map() } = {}) {
  const cidOf = (i) => i.id.split("-")[1];
  const vidOf = (i) => i.url?.match(/\/x\/page\/([a-z0-9]+)\.html/i)?.[1] ?? null;
  // 先用 resolveLatestVideos 已取到的分集元数据回填，避免重复请求
  for (const it of items) {
    if (it.duration != null) continue;
    const m = apiMeta.get(cidOf(it));
    const ep = epNumOf(it.episode);
    if (!m) continue;
    const d = ep != null ? m.byEp.get(ep) : undefined;
    if (d) it.duration = d;
    else if (m.maxEp > 0) {
      const latest = [...m.byEp.entries()].filter(([k, v]) => v > 0).sort((a, b) => b[0] - a[0])[0];
      if (latest) it.duration = latest[1];
    }
  }
  const need = items.filter((i) => i.duration == null);
  if (!need.length) {
    log(`腾讯时长：全部命中接口缓存（${items.length} 条）`);
    return;
  }
  const uniq = [...new Map(need.map((i) => [cidOf(i), i])).values()].slice(0, fetchLimit);
  let ok = 0;
  for (const it of uniq) {
    const cid = cidOf(it);
    try {
      const list = await fetchEpisodeList(cid, vidOf(it) ?? "");
      if (!list.length) {
        log(`GetPageData 空列表 ${it.title}`);
        continue;
      }
      const epNum = epNumOf(it.episode);
      const pick =
        (vidOf(it) ? list.find((x) => x.vid === vidOf(it)) : null) ??
        (epNum > 0 ? list.find((x) => x.epNum === epNum && !x.extra) ?? list.find((x) => x.epNum === epNum) : null) ??
        [...list].reverse().find((x) => !x.extra) ??
        list[list.length - 1];
      if (pick && pick.duration > 0) {
        for (const item of items) {
          if (cidOf(item) === cid && item.duration == null) item.duration = pick.duration;
        }
        ok++;
      }
      // 完结剧总集数兜底：分集列表从第1集起且该条目无「全X集」文案时，
      // 以列表最大正剧集数为总集数（连载中剧集不推断，避免把「已更新N集」误作总集数）
      const real = list.filter((x) => !x.extra && x.epNum > 0);
      const minEp = Math.min(...real.map((x) => x.epNum));
      const maxEp = Math.max(...real.map((x) => x.epNum));
      const isFinale = /大结局|结局点映/.test(`${it.episode ?? ""} ${it.badge ?? ""}`);
      if (minEp === 1 && maxEp > 0 && isFinale) {
        for (const item of items) {
          if (cidOf(item) === cid && item.total == null) item.total = maxEp;
        }
      }
    } catch (err) {
      log(`GetPageData 失败 ${it.title}: ${err.message}`);
    }
    await sleep(300);
  }
  log(`腾讯时长富集：${ok}/${uniq.length} 个 cid 获取到时长`);
}
