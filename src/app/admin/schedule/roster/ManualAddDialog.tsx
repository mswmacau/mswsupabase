"use client";

/**
 * 後台「手動補登」對話框（現場 walk-in／電話報名）
 *
 * 為什麼要有：
 *   名單頁原本只能看與匯出。現場有人臨時到、或電話報名，
 *   站主只能請對方自己用手機報，否則名單與出席對不上。
 *
 * 流程：輸入姓名／電話 → 選會員 → 選狀態 → 送出
 *   · 已確認：立即發簽到分與活動出席分（未舉行的場次會被 DB 擋下）
 *   · 待確認：先佔名額，當日再按確認
 *
 * 會員搜尋走 /api/admin/training/registrations/members（schedule 模組 write，
 * 只回 id／姓名／電話，不含電郵）。
 */

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search, UserPlus, X } from "lucide-react";
import { AdminError, AdminModal } from "@/components/admin/ui";

type Member = { id: string; name: string; phone: string | null };

/** 名單頁表頭那顆「手動補登」按鈕（自帶開關，讓 server component 不必管 state） */
export function ManualAddButton({
  sessionId,
  sessionLabel,
}: {
  sessionId: string;
  sessionLabel: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-9 items-center gap-1.5 border border-vital/50 bg-vital/10 px-3 text-xs font-semibold text-white transition hover:bg-vital/20"
      >
        <UserPlus size={13} aria-hidden />
        手動補登
      </button>
      {open && (
        <ManualAddDialog
          sessionId={sessionId}
          sessionLabel={sessionLabel}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function ManualAddDialog({
  sessionId,
  sessionLabel,
  onClose,
}: {
  sessionId: string;
  sessionLabel: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [list, setList] = useState<Member[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<Member | null>(null);
  const [status, setStatus] = useState<"approved" | "pending">("approved");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (picked) return;
    const term = q.trim();
    if (term.length === 0) return;

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/admin/training/registrations/members?q=${encodeURIComponent(term)}`,
          { signal: controller.signal }
        );
        const data = (await res.json().catch(() => null)) as
          | { ok?: boolean; error?: string; members?: Member[] }
          | null;

        if (!res.ok || !data?.ok) {
          setError(data?.error ?? "搜尋會員失敗。");
          setList([]);
          return;
        }
        setError(null);
        setList(data.members ?? []);
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          setError("網路錯誤，請稍後再試。");
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, picked]);

  async function submit() {
    if (!picked) {
      setError("請先選擇會員。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/training/registrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: sessionId,
          user_id: picked.id,
          status,
          note: note.trim() || undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;

      if (!res.ok || !data?.ok) {
        setError(data?.error ?? "補登失敗，請稍後再試。");
        return;
      }

      router.refresh();
      onClose();
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminModal
      title="手動補登報名"
      description={sessionLabel}
      onClose={() => {
        if (!busy) onClose();
      }}
      dismissible={!busy}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="btn-base btn-ghost"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={busy || !picked}
            className="btn-base btn-vital"
          >
            {busy ? (
              <>
                <Loader2 size={16} className="animate-spin" /> 補登中…
              </>
            ) : (
              <>
                <UserPlus size={16} /> 補登
              </>
            )}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <AdminError message={error} />}

        {/* 已選會員 */}
        {picked ? (
          <div className="flex items-center justify-between gap-3 border border-vital/40 bg-vital/10 px-3 py-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{picked.name}</p>
              <p className="text-xs text-white/55">{picked.phone ?? "未填電話"}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                setPicked(null);
                setQ("");
                setList([]);
              }}
              disabled={busy}
              className="shrink-0 text-white/50 transition hover:text-white"
              aria-label="重新選擇會員"
            >
              <X size={16} />
            </button>
          </div>
        ) : (
          <div>
            <label className="label" htmlFor="msw-member-search">
              搜尋會員（姓名或電話）
            </label>
            <div className="relative">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40"
                aria-hidden
              />
              <input
                id="msw-member-search"
                type="search"
                value={q}
                onChange={(e) => {
                  const val = e.target.value;
                  setQ(val);
                  if (val.trim().length === 0) setList([]);
                }}
                maxLength={40}
                autoComplete="off"
                placeholder="例：陳大文 或 6612"
                className="w-full border border-white/20 bg-black/30 py-2 pl-9 pr-3 text-sm text-white placeholder:text-white/35 focus:border-vital focus:outline-none"
              />
              {searching && (
                <Loader2
                  size={15}
                  className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-white/40"
                  aria-hidden
                />
              )}
            </div>

            {q.trim().length > 0 && !searching && list.length === 0 && (
              <p className="mt-2 text-xs text-white/45">
                找不到符合的會員。只搜尋正式會員（測試帳號不在名單內）。
              </p>
            )}

            {list.length > 0 && (
              <ul className="mt-2 max-h-56 divide-y divide-white/10 overflow-y-auto border border-white/15">
                {list.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setPicked(m);
                        setError(null);
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition hover:bg-white/[0.06]"
                    >
                      <span className="min-w-0 truncate text-sm font-semibold text-white">
                        {m.name}
                      </span>
                      <span className="shrink-0 text-xs text-white/50">{m.phone ?? "—"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* 狀態 */}
        <fieldset>
          <legend className="label mb-1">補登狀態</legend>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { key: "approved", label: "已確認（立即發分）" },
                { key: "pending", label: "待確認（先佔名額）" },
              ] as const
            ).map((opt) => (
              <label
                key={opt.key}
                className={`inline-flex min-h-9 cursor-pointer items-center gap-2 border px-3 text-xs font-semibold transition ${
                  status === opt.key
                    ? "border-vital bg-vital/15 text-white"
                    : "border-white/20 text-white/65 hover:border-white/40"
                }`}
              >
                <input
                  type="radio"
                  name="msw-add-status"
                  value={opt.key}
                  checked={status === opt.key}
                  onChange={() => setStatus(opt.key)}
                  disabled={busy}
                  className="h-3.5 w-3.5"
                />
                {opt.label}
              </label>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-white/50">
            未舉行的場次只能補成「待確認」；當日再按確認才會發分。
          </p>
        </fieldset>

        {/* 備註 */}
        <label className="block">
          <span className="label mb-1 block">備註（選填）</span>
          <input
            type="text"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            disabled={busy}
            placeholder="例：現場現金繳費、電話報名"
            className="w-full border border-white/20 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-white/35 focus:border-vital focus:outline-none"
          />
        </label>
      </div>
    </AdminModal>
  );
}
