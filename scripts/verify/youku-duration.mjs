/**
 * 优酷时长/总集数富集回归（防复发）
 *
 * 背景：优酷 show_page 逐条请求，反爬阈值很低。2026-12 实测——
 *   - 3s 间隔：连续 40 条零风控；
 *   - 1.2s 间隔：约 3~5 条即命中 _____tmd_____/punish，随后原有退避重试
 *     （8+12+16=36s）把单条耗时放大到 40s 量级，40 条直接超过平台 240s 超时，
 *     整份优酷数据丢失并退回旧快照（线上曾长期如此）。
 *
 * 本脚本验证：按生产间隔（SHOW_PAGE_DELAY_MS）请求 N 条 show_page，
 * 命中率与耗时是否符合预期。命中率骤降或耗时暴涨即说明间隔需上调。
 *
 * 用法：node scripts/verify/youku-duration.mjs [样本数，默认 8]
 */
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SAMPLE = Number(process.argv[2] ?? 8);

// 与生产一致：从 history.json 收集真实 showId
function loadShowIds() {
  const ids = [];
  try {
    const hist = JSON.parse(readFileSync(join(ROOT, "data", "history.json"), "utf8"));
    for (const w of hist.weeks ?? []) {
      for (const it of w.items ?? []) {
        if (it.platform !== "youku" || !it.url) continue;
        const m = it.url.match(/id_([a-z0-9]+)\.html/);
        if (m && !ids.includes(m[1])) ids.push(m[1]);
      }
    }
  } catch {
    /* 无归档时回退空列表 */
  }
  return ids;
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 从 show_page HTML 提取时长与总集数（与脚本内 extractDurations 同口径的最简版） */
function extract(html) {
  const nums = [...html.matchAll(/"duration"\s*:\s*(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  const total = html.match(/"episodeTotal"\s*:\s*(\d+)/)?.[1];
  return { duration: nums.length ? Math.max(...nums) : null, total: total ? Number(total) : null };
}

const ids = loadShowIds().slice(0, SAMPLE);
if (!ids.length) {
  console.log("SKIP: data/history.json 无优酷 showId（先跑一次 pnpm run sync）");
  process.exit(0);
}

// 生产间隔（与 scripts/youku.mjs 的 SHOW_PAGE_DELAY_MS 保持一致）
const DELAY = 3000;
const t0 = Date.now();
let ok = 0;
let challenged = 0;

for (const id of ids) {
  const url = "https://www.youku.com/show_page/id_" + id + ".html";
  try {
    const res = await fetch(url, {
      headers: { "user-agent": UA, referer: "https://www.youku.com/ku/webcomic" },
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    });
    const html = await res.text();
    const isChallenge = html.length < 10000 || html.includes("_____tmd_____");
    if (isChallenge) {
      challenged++;
      console.log("  CHALLENGE " + id);
    } else {
      const { duration, total } = extract(html);
      if (duration) ok++;
      console.log("  ok " + id + " duration=" + duration + " total=" + total);
    }
  } catch (e) {
    challenged++;
    console.log("  ERR " + id + " " + e.message.slice(0, 50));
  }
  await sleep(DELAY);
}

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
const rate = (ok / ids.length) * 100;
console.log("\n样本 " + ids.length + " 条 | 成功 " + ok + " | 风控 " + challenged + " | 耗时 " + elapsed + "s | 命中率 " + rate.toFixed(0) + "%");

if (rate < 90) {
  console.log("FAIL: 命中率低于 90%，请检查 show_page 间隔（当前 " + DELAY + "ms）是否被平台调低阈值");
  process.exit(1);
}
if (challenged > 0) {
  console.log("WARN: 出现 " + challenged + " 条风控，建议上调间隔");
}
console.log("PASS: 优酷时长富集在 " + DELAY + "ms 间隔下正常");
