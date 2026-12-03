import type { Ref } from "react";
import { SearchIcon } from "../lib/icons";

export function SearchBox({
  value,
  onChange,
  inputRef,
}: {
  value: string;
  onChange: (v: string) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="search-box board-search">
      <SearchIcon />
      {/* 快捷键提示是桌面端专属能力，移动端没有物理键盘，占位文案过长会被截断，
          故拆成两个 span：移动端隐藏提示部分。 */}
      <input
        ref={inputRef}
        placeholder="搜索剧集标题…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="搜索剧集标题"
      />
      <kbd className="search-kbd" aria-hidden="true">/</kbd>
      {value ? (
        <button className="search-clear" aria-label="清空搜索" onClick={() => onChange("")}>
          ×
        </button>
      ) : null}
    </div>
  );
}
