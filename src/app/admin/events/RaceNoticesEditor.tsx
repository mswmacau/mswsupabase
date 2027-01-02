"use client";

import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import {
  RACE_NOTICES_MAX_CHARS,
  RACE_NOTICE_MAX_ITEMS,
  RACE_NOTICE_PRESETS,
  RACE_NOTICE_TITLE_MAX,
  serializedNoticesLength,
  type RaceNoticeItem,
} from "@/lib/race-notices";

/**
 * 後台賽事「賽前須知與注意事項」多項目編輯器
 *
 * 適用於香港 HYROX 及日後所有賽事：
 *   · 內建「上架／下架」開關，控制前台賽事頁與會員中心的「② 賽前準備」按鈕是否開放。
 *   · 可一鍵套用常用分類（註冊與報到、場地圈數、比賽時留意事項、集合與交通），
 *     或自由新增任意自訂標題與多行內容（最多 20 項、總計 5000 字內）。
 *   · 支援上下調整順序與刪除；資料存在既有 events.body，複製賽事時會自動帶走。
 */
let nextNoticeSeq = 1;
function createNoticeId(): string {
  const seq = nextNoticeSeq;
  nextNoticeSeq += 1;
  return `n-new-${seq}`;
}

export function RaceNoticesEditor({
  items,
  published,
  onChange,
  onPublishedChange,
  error,
}: {
  items: RaceNoticeItem[];
  published: boolean;
  onChange: (next: RaceNoticeItem[]) => void;
  onPublishedChange: (next: boolean) => void;
  error?: string;
}) {
  const usedChars = serializedNoticesLength(items, published);
  const overLimit = usedChars > RACE_NOTICES_MAX_CHARS;
  const canAdd = items.length < RACE_NOTICE_MAX_ITEMS;

  function addItem(title = "") {
    if (!canAdd) return;
    onChange([...items, { id: createNoticeId(), title, content: "" }]);
  }

  function updateItem(index: number, patch: Partial<RaceNoticeItem>) {
    const next = items.map((item, idx) =>
      idx === index ? { ...item, ...patch } : item
    );
    onChange(next);
  }

  function moveItem(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
  }

  function removeItem(index: number) {
    onChange(items.filter((_, idx) => idx !== index));
  }

  return (
    <div
      data-race-notices-editor
      className="rounded-xl border border-ink-line bg-ink-soft/70 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="text-sm font-bold text-white">
            賽前須知與注意事項（多項目自由新增）
          </span>
          <p className="mt-0.5 text-xs text-white/50">
            可建立註冊、場地圈數、比賽留意事項等任意多個分項，取代群組重複發放；日後所有賽事通用。
          </p>
        </div>
        <span
          className={`shrink-0 text-xs tabular-nums ${
            overLimit ? "font-semibold text-red-300" : "text-white/50"
          }`}
        >
          {items.length}/{RACE_NOTICE_MAX_ITEMS} 項 · {usedChars}/
          {RACE_NOTICES_MAX_CHARS} 字
        </span>
      </div>

      {/* 前台「② 賽前準備」上架／下架控制列 */}
      <div
        data-race-notices-publish-bar
        className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 ${
          published
            ? "border-emerald-500/40 bg-emerald-500/10"
            : "border-amber-500/35 bg-amber-500/10"
        }`}
      >
        <div className="min-w-0 flex-1">
          <p
            className={`text-xs font-bold ${
              published ? "text-emerald-200" : "text-amber-200"
            }`}
          >
            {published
              ? "目前狀態：已上架（前台「② 賽前準備」已開放按鈕）"
              : "目前狀態：已下架（前台「② 賽前準備」顯示未開放）"}
          </p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-white/65">
            {published
              ? "前台賽事頁與會員中心會開放按鈕，點擊進入後才看到以下注意事項內容（記得按最下方「儲存變更」）。"
              : "編輯完成後按右側「上架並開放」並儲存變更，前台「② 賽前準備」才會開放按鈕。"}
          </p>
        </div>
        <button
          type="button"
          data-act="toggle-notices-publish"
          aria-pressed={published}
          onClick={() => onPublishedChange(!published)}
          className={`inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 text-xs font-bold transition ${
            published
              ? "border-white/25 bg-ink text-white/85 hover:border-amber-400/60 hover:text-amber-200"
              : "border-emerald-400/60 bg-emerald-600 text-white hover:bg-emerald-500"
          }`}
        >
          {published ? (
            <>
              <EyeOff size={14} aria-hidden />
              下架隱藏
            </>
          ) : (
            <>
              <Eye size={14} aria-hidden />
              上架並開放
            </>
          )}
        </button>
      </div>

      {/* 一鍵快速新增常用分項 + 自訂項目 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {RACE_NOTICE_PRESETS.map((preset) => (
          <button
            key={preset.title}
            type="button"
            disabled={!canAdd}
            onClick={() => addItem(preset.title)}
            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-white/15 bg-ink px-2.5 text-xs font-semibold text-white/80 transition hover:border-cobalt/60 hover:bg-cobalt/15 hover:text-white disabled:opacity-40"
          >
            <Plus size={12} aria-hidden /> {preset.label}
          </button>
        ))}
        <button
          type="button"
          data-act="add-custom-notice"
          disabled={!canAdd}
          onClick={() => addItem("")}
          className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-vital/45 bg-vital/15 px-2.5 text-xs font-semibold text-red-100 transition hover:bg-vital/25 disabled:opacity-40"
        >
          <Plus size={12} aria-hidden /> 自訂項目
        </button>
      </div>

      {/* 項目清單 */}
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-white/15 px-3 py-4 text-center text-xs text-white/50">
          尚未新增注意事項項目。點上方按鈕即可建立（例如：註冊與報到、場地圈數、比賽時留意事項）。
        </p>
      ) : (
        <div className="space-y-3">
          {items.map((item, idx) => {
            const preset = RACE_NOTICE_PRESETS.find((p) => p.title === item.title);
            return (
              <div
                key={item.id}
                data-race-notice-item={idx}
                className="rounded-lg border border-white/10 bg-ink p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold tabular-nums text-vital-bright">
                    項目 {String(idx + 1).padStart(2, "0")}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="上移項目"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md border border-white/15 text-white/70 transition hover:border-white/35 hover:text-white disabled:opacity-30"
                    >
                      <ArrowUp size={13} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="下移項目"
                      disabled={idx === items.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md border border-white/15 text-white/70 transition hover:border-white/35 hover:text-white disabled:opacity-30"
                    >
                      <ArrowDown size={13} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="刪除此項目"
                      onClick={() => removeItem(idx)}
                      className="inline-flex min-h-9 items-center gap-1 rounded-md border border-red-500/35 px-2 text-xs font-semibold text-red-300 transition hover:bg-red-500/10"
                    >
                      <Trash2 size={12} aria-hidden /> 刪除
                    </button>
                  </div>
                </div>

                <div>
                  <label className="label" htmlFor={`rn-title-${item.id}`}>
                    項目標題 *
                  </label>
                  <input
                    id={`rn-title-${item.id}`}
                    className="field"
                    value={item.title}
                    maxLength={RACE_NOTICE_TITLE_MAX}
                    onChange={(e) => updateItem(idx, { title: e.target.value })}
                    placeholder="例如：註冊與報到、場地圈數、比賽時留意事項"
                  />
                </div>

                <div>
                  <label className="label" htmlFor={`rn-content-${item.id}`}>
                    詳細內容（支援換行與貼上 https:// 連結）
                  </label>
                  <textarea
                    id={`rn-content-${item.id}`}
                    className="field min-h-24 resize-y"
                    value={item.content}
                    onChange={(e) => updateItem(idx, { content: e.target.value })}
                    placeholder={
                      preset?.placeholder ??
                      "輸入參賽者需要留意的重點（可直接貼上官方說明網址，前台會自動變成可點擊連結）"
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
