import { ErrIcon, WarnIcon } from "../lib/icons";

const PLATFORM_LABEL: Record<string, string> = {
  bili: "哔哩哔哩",
  tencent: "腾讯视频",
  youku: "优酷",
  iqiyi: "爱奇艺",
};

/**
 * 数据陈旧提示。
 * 单平台抓取失败时同步任务会沿用上次成功快照，此时 generatedAt 仍是最新，
 * 但该平台数据可能是几天前的。必须显式告知，否则用户会把过期排期当成今天的更新。
 */
export function StaleBanner({ stale }: { stale: { platform: string; days: number }[] }) {
  if (!stale.length) return null;
  const parts = stale.map((s) => `${PLATFORM_LABEL[s.platform] ?? s.platform}（${s.days} 天前）`);
  return (
    // 用 details 折叠：移动端首屏宝贵，过期提示保持一行摘要，需要时再展开
    <details className="warn-banner stale-banner" role="status" aria-live="polite">
      <summary className="warn-text">
        <span className="warn-title">
          <WarnIcon style={{ width: 14, height: 14, verticalAlign: "-2px", marginRight: 4 }} />
          部分平台数据已过期
          <span className="warn-summary-arrow" aria-hidden="true">▾</span>
        </span>
      </summary>
      <span className="warn-body">
        {parts.join("、")} 抓取失败，当前展示的是上次成功抓取的旧数据，排期可能不是最新的。
      </span>
    </details>
  );
}

export function WarnBanner({ onClose }: { onClose: () => void }) {
  return (
    <div className="warn-banner" role="status" aria-live="polite">
      <WarnIcon />
      <div className="warn-text">
        <span className="warn-title">数据提示：</span>
        <span className="warn-body">
          已默认过滤时长不足 10 分钟（&lt;600 秒）的短剧条目（可在工具栏「短剧过滤」调整阈值或关闭），
          并已排除动态漫/AI动漫/泡面番内容；详情见同步日志 warnings
        </span>
      </div>
      <div className="warn-actions">
        <button className="btn sm" onClick={onClose}>知道了</button>
      </div>
    </div>
  );
}

export function ErrorBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="err-banner" role="status" aria-live="polite">
      <ErrIcon />
      <div>
        <b>腾讯视频抓取失败</b>（网络超时）—— 当前展示上次成功数据，稍后自动重试
      </div>
      <div className="err-actions">
        <button className="btn danger-ghost sm" onClick={onRetry}>立即重试</button>
      </div>
    </div>
  );
}
