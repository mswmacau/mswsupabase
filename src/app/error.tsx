"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { reportClientError } from "@/components/ErrorReporter";

/**
 * 全站錯誤邊界（M-05，2026-12-11）。
 *
 * 為什麼要有這一頁：
 *   原本整個 src/app 沒有任何 error.tsx／global-error.tsx，
 *   任何頁面在渲染期拋出未捕捉例外，會員見到的是 Next.js 預設的
 *   「Application error: a server-side exception has occurred」＋ 一串 digest，
 *   沒有品牌、沒有導覽、沒有回首頁或重試。404 有設計過，500 反而裸奔。
 *
 * 這一頁必須是 client component（Next.js 契約），
 * 放在 app/ 根層，涵蓋所有下層路由；admin 另有自己的邊界（見 admin/error.tsx）。
 *
 * 刻意不顯示 error.message／digest 以外的技術細節：
 *   · message 可能含 SQL／表名／路徑，公開頁不能漏
 *   · digest 只給站方對 log 用，用小字呈現
 */
export default function GlobalRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  /* 2026-12-11：只加記錄，不改下方任何 UI 文案與樣式。
     走 reportClientError 與 ErrorReporter 共用同一組去重（60 秒），
     使用者連按「重試一次」不會把同一筆錯誤灌成一排。 */
  useEffect(() => {
    reportClientError({
      source: "boundary",
      message: error.message || "Route error",
      stack: error.stack,
      digest: error.digest,
    });
  }, [error]);

  return (
    <section className="container-msw flex min-h-[60vh] flex-col justify-center py-24">
      <span className="inline-flex w-fit items-center gap-2 border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.18em] text-amber-300">
        <AlertTriangle size={13} /> 500
      </span>
      <h1 className="display-xl mt-4">這一頁暫時出錯</h1>
      <p className="mt-5 max-w-xl text-sm leading-relaxed text-white/70">
        系統讀取資料時遇到問題，這一頁暫時顯示不到。你可以重試一次；
        如果仍然不行，請稍後再回來，或先去看其他頁面。
      </p>
      <p className="mt-2 max-w-xl text-xs leading-relaxed text-white/45">
        你的資料沒有被修改，報名與付款紀錄不受影響。
      </p>

      <div className="mt-9 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => reset()}
          className="btn-base btn-vital min-h-11"
        >
          <RotateCw size={16} /> 重試一次
        </button>
        <Link href="/" className="btn-base btn-ghost btn-slab min-h-11">
          回到主頁
        </Link>
        <Link href="/events" className="btn-base btn-ghost btn-slab min-h-11">
          查看活動
        </Link>
      </div>

      {error.digest ? (
        <p className="mt-8 font-mono text-[11px] text-white/35">
          錯誤代號：{error.digest}
        </p>
      ) : null}
    </section>
  );
}
