/**
 * GET /api/admin/training/registrations — 班表報名名單（後台，只讀）
 *
 * 背景（2026-12-11 站主回報）：
 *   會員在日曆報名 → 後台按「確認」後紀錄從待確認清單消失，
 *   沒有地方看報名人數／名單，也不能像活動報名那樣匯出 CSV。
 *   本端點補上「按場次／按日／按月」的查詢與匯出，資料源是
 *   public.training_checkins（不改任何表、不發分、不寫稽核）。
 *
 * 查詢參數（三選一，優先順序 session_id > date > year+month）：
 *   ?session_id=<uuid>     單場名單（含 pending / approved / rejected）
 *   ?date=YYYY-MM-DD       某日全部場次（含各場名單）
 *   ?year=2026&month=12    該月每場報名統計（不帶名單，給列表頁用）
 *
 * 共通：
 *   ?format=csv            直接回 CSV（UTF-8 BOM，Excel 可直接開）
 *                          session_id → 單場；date → 當日；year/month → 整月
 *
 * 回應（JSON）：
 *   session_id → { ok, session, entries }
 *   date       → { ok, date, sessions: [{ ...session, entries }] }
 *   year+month → { ok, year, month, sessions: [...統計] , totals }
 *
 * 授權：authorizeModule("schedule") —— 與 /admin/schedule 同一模組（read 即可）。
 * 錯誤：全部回 JSON（H6），CSV 分支的參數錯誤仍回 JSON 方便除錯。
 */

import { authorizeModule } from "@/lib/admin-guard";
import {
  isUuid,
  jsonInternal,
  jsonMethodNotAllowed,
  jsonNotFound,
  jsonOk,
  jsonValidation,
} from "@/lib/api";
import {
  buildRosterCsv,
  csvDisposition,
  hhmm,
  loadDayRoster,
  loadMonthRoster,
  loadMonthRosterDetails,
  loadSessionRoster,
  sessionName,
  timeRangeText,
} from "@/lib/training-roster";

export const dynamic = "force-dynamic";

/** 統一的 CSV 回應（含 BOM；Excel 中文不亂碼） */
function csvResponse(body: string, filename: string) {
  return new Response("\uFEFF" + body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": csvDisposition(filename),
      "Cache-Control": "no-store",
    },
  });
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  try {
    const auth = await authorizeModule("schedule");
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const url = new URL(request.url);
    const sessionId = (url.searchParams.get("session_id") ?? "").trim();
    const date = (url.searchParams.get("date") ?? "").trim();
    const yearRaw = url.searchParams.get("year");
    const monthRaw = url.searchParams.get("month");
    const format = (url.searchParams.get("format") ?? "").trim().toLowerCase();
    const wantCsv = format === "csv";

    /* ---------- ① 單場 ---------- */
    if (sessionId) {
      if (!isUuid(sessionId)) {
        return jsonValidation({ session_id: "編號格式錯誤。" });
      }

      const detail = await loadSessionRoster(supabase, sessionId);
      if (!detail) return jsonNotFound("找不到這個訓練場次。");

      if (wantCsv) {
        const name = sessionName({
          title: detail.session.title,
          class_name: detail.session.class_name,
        });
        const file = `MSW-班表報名-${detail.session.session_date}-${hhmm(
          detail.session.start_time
        ).replace(":", "") || "0000"}-${name}.csv`;
        return csvResponse(buildRosterCsv([detail]), file);
      }

      return jsonOk({
        session: detail.session,
        entries: detail.entries,
      });
    }

    /* ---------- ② 某日 ---------- */
    if (date) {
      if (!DATE_RE.test(date)) {
        return jsonValidation({ date: "日期格式需為 YYYY-MM-DD。" });
      }

      const details = await loadDayRoster(supabase, date);

      if (wantCsv) {
        return csvResponse(
          buildRosterCsv(details),
          `MSW-班表報名-${date}.csv`
        );
      }

      return jsonOk({ date, sessions: details });
    }

    /* ---------- ③ 某月統計／整月匯出 ---------- */
    const year = Number(yearRaw);
    const month = Number(monthRaw);

    if (
      !Number.isInteger(year) ||
      year < 2024 ||
      year > 2100 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    ) {
      return jsonValidation(
        { year: "年份需介於 2024 與 2100 之間。", month: "月份需介於 1 與 12 之間。" },
        "請提供 session_id、date，或有效的 year 與 month。"
      );
    }

    if (wantCsv) {
      const details = await loadMonthRosterDetails(supabase, year, month);
      return csvResponse(
        buildRosterCsv(details),
        `MSW-班表報名-${year}-${String(month).padStart(2, "0")}.csv`
      );
    }

    const sessions = await loadMonthRoster(supabase, year, month);
    const totals = sessions.reduce(
      (acc, s) => {
        acc.pending += s.pending;
        acc.approved += s.approved;
        acc.rejected += s.rejected;
        acc.taken += s.taken;
        return acc;
      },
      { pending: 0, approved: 0, rejected: 0, taken: 0 }
    );

    return jsonOk({
      year,
      month,
      sessions: sessions.map((s) => ({
        ...s,
        name: sessionName({ title: s.title, class_name: s.class_name }),
        time_range: timeRangeText(s.start_time, s.end_time),
      })),
      totals,
      count: sessions.length,
    });
  } catch (err) {
    return jsonInternal("GET /api/admin/training/registrations", err);
  }
}

/** 未實作的方法也要回 JSON，不要讓框架回 405 空 body（H6） */
export async function POST() {
  return jsonMethodNotAllowed();
}
