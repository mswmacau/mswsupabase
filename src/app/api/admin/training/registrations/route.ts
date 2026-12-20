/**
 * /api/admin/training/registrations — 班表報名名單（後台）
 *
 * 背景（2026-12-11 站主回報）：
 *   會員在日曆報名 → 後台按「確認」後紀錄從待確認清單消失，
 *   沒有地方看報名人數／名單，也不能像活動報名那樣匯出 CSV。
 *   本端點補上「按場次／按日／按月」的查詢與匯出，資料源是
 *   public.training_checkins。
 *
 * GET（只讀）
 *   查詢參數（三選一，優先順序 session_id > date > year+month）：
 *     ?session_id=<uuid>     單場名單（含 pending / approved / rejected）
 *     ?date=YYYY-MM-DD       某日全部場次（含各場名單）
 *     ?year=2026&month=12    該月每場報名統計（不帶名單，給列表頁用）
 *     ?format=csv            直接回 CSV（UTF-8 BOM，Excel 可直接開）
 *
 * POST（補登）       body { session_id, user_id, status?, note? }
 * PATCH（改狀態）    body { checkin_id, action: approve|reject|revoke, note? }
 * DELETE（刪除）     ?checkin_id=<uuid>&reason=
 *
 * 寫入一律要求 schedule 模組的 write 權限；真正的事務邊界在 DB RPC
 * （migration-20261211-roster-edit.sql），API 只做參數驗證與稽核。
 * 錯誤：全部回 JSON（H6），CSV 分支的參數錯誤仍回 JSON 方便除錯。
 */

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorizeModule } from "@/lib/admin-guard";
import { writeAuditLog } from "@/lib/audit";
import { csvResponse, sanitizeFilePart } from "@/lib/csv-export";
import { todayISO } from "@/lib/utils";
import {
  isUuid,
  jsonBadJson,
  jsonConflict,
  jsonForbidden,
  jsonInternal,
  jsonNotFound,
  jsonOk,
  jsonValidation,
  readJson,
} from "@/lib/api";
import {
  buildRosterCsv,
  hhmm,
  loadDayRoster,
  loadMonthRoster,
  loadMonthRosterDetails,
  loadSessionRoster,
  sessionName,
  timeRangeText,
} from "@/lib/training-roster";

export const dynamic = "force-dynamic";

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
        const hhmmPart =
          hhmm(detail.session.start_time).replace(":", "") || "0000";
        return csvResponse({
          csv: buildRosterCsv([detail]),
          filenameZh: `MSW-班表報名-${detail.session.session_date}-${hhmmPart}-${sanitizeFilePart(name, "場次")}.csv`,
          filenameAscii: `training-roster-${detail.session.session_date}-${hhmmPart}.csv`,
        });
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
        return csvResponse({
          csv: buildRosterCsv(details),
          filenameZh: `MSW-班表報名-${date}.csv`,
          filenameAscii: `training-roster-${date}.csv`,
        });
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
      const ym = `${year}-${String(month).padStart(2, "0")}`;
      return csvResponse({
        csv: buildRosterCsv(details),
        filenameZh: `MSW-班表報名-${ym}.csv`,
        filenameAscii: `training-roster-${ym}.csv`,
      });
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

/* =============================================================
 * 寫入：確認／駁回／撤銷／刪除／補登
 *
 * 為什麼集中在同一支 route：
 *   · 四種動作共用同一道守衛（schedule 模組 write）與同一套稽核格式，
 *     分散成四支 API 很容易出現「有一支忘了檢查權限」。
 *   · 真正的事務邊界在 DB 的 RPC（見 migration-20261211-roster-edit.sql）：
 *     撤銷與刪除都要「改狀態 + 沖銷積分」同時成立，API 端只負責驗參數。
 *
 * 錯誤碼對映：RPC 以 raise 的 message 當語意碼（CHECKIN_PENDING 等），
 * 這裡翻成中文並給對應 HTTP status；migration 未跑（42883 / PGRST202）
 * 回 503 並明講要跑哪一支，不要讓站主看到裸的 500。
 * ============================================================= */

/** body 取字串 */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const RPC_ERRORS: Record<string, { msg: string; status: 400 | 403 | 404 | 409 }> = {
  CHECKIN_NOT_FOUND: { msg: "找不到這筆報名紀錄，可能已被刪除。", status: 404 },
  SESSION_NOT_FOUND: { msg: "找不到這個訓練場次。", status: 404 },
  MEMBER_NOT_FOUND: { msg: "找不到這個會員。", status: 404 },
  ONLY_ADMIN: { msg: "權限不足。", status: 403 },
  CHECKIN_PENDING: { msg: "這筆還沒確認，請用「駁回」而不是「撤銷」。", status: 409 },
  CHECKIN_NOT_APPROVED: { msg: "只有已確認的報名可以撤銷。", status: 409 },
  ALREADY_REGISTERED: { msg: "這位會員在這場已經有報名紀錄。", status: 409 },
  SESSION_FULL: { msg: "這場名額已滿，請先加大名額或改補其他場次。", status: 409 },
  SESSION_CANCELLED: { msg: "這場已經取消，不能補登。", status: 409 },
  SESSION_NOT_STARTED: {
    msg: "場次還沒到，不能先標成已確認。請先補成「待確認」，當日再確認。",
    status: 409,
  },
  BAD_STATUS: { msg: "狀態不正確。", status: 400 },
};

/** Supabase RPC 錯誤 → 中文 JSON */
function rpcError(where: string, error: unknown) {
  const rec = (error ?? {}) as { code?: string; message?: string };
  const code = typeof rec.code === "string" ? rec.code : "";
  const message = typeof rec.message === "string" ? rec.message : "";

  if (code === "42883" || code === "PGRST202") {
    return jsonConflict(
      "資料庫尚未安裝名單編輯功能，請先執行 supabase/migration-20261211-roster-edit.sql。"
    );
  }

  const hit = RPC_ERRORS[message];
  if (hit) {
    if (hit.status === 404) return jsonNotFound(hit.msg);
    if (hit.status === 400) return jsonValidation({}, hit.msg);
    if (hit.status === 403) return jsonForbidden();
    return jsonConflict(hit.msg);
  }

  return jsonInternal(where, error);
}

/** 稽核摘要用的「會員｜場次」描述（取不到就退化成 id，永不拋錯） */
async function describeTarget(
  supabase: SupabaseClient,
  userId: string,
  sessionId: string
): Promise<{ member: string; session: string }> {
  let member = userId.slice(0, 8);
  let session = sessionId.slice(0, 8);
  try {
    const { data: p } = await supabase
      .from("profiles")
      .select("display_name, full_name")
      .eq("id", userId)
      .maybeSingle();
    const name =
      ((p?.full_name as string | null) ?? "").trim() ||
      ((p?.display_name as string | null) ?? "").trim();
    if (name) member = name;

    const { data: s } = await supabase
      .from("training_sessions")
      .select("session_date, start_time, title")
      .eq("id", sessionId)
      .maybeSingle();
    if (s?.session_date) {
      const time = String(s.start_time ?? "").slice(0, 5);
      session = `${s.session_date}${time ? " " + time : ""}`;
    }
  } catch {
    /* best-effort：摘要失敗不影響主流程 */
  }
  return { member, session };
}

/** 寫入成功後讓相關頁面快取失效 */
function revalidateRoster() {
  revalidatePath("/admin/schedule/roster");
  revalidatePath("/admin/schedule");
  revalidatePath("/admin/review");
  revalidatePath("/admin/checkins");
  revalidatePath("/admin");
}

/**
 * POST — 後台手動補登（現場 walk-in／電話報名）
 * body: { session_id, user_id, status?: "approved"|"pending", note?: string }
 */
export async function POST(request: Request) {
  try {
    const auth = await authorizeModule("schedule", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const sessionId = text(body.session_id);
    const userId = text(body.user_id);
    const status = text(body.status) || "approved";
    const note = text(body.note).slice(0, 200);

    const fields: Record<string, string> = {};
    if (!isUuid(sessionId)) fields.session_id = "請選擇場次。";
    if (!isUuid(userId)) fields.user_id = "請選擇會員。";
    if (status !== "approved" && status !== "pending") fields.status = "狀態不正確。";
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    const { data, error } = await supabase.rpc("admin_add_checkin", {
      p_session_id: sessionId,
      p_user_id: userId,
      p_status: status,
      p_note: note || null,
    });

    if (error) return rpcError("POST /api/admin/training/registrations rpc admin_add_checkin", error);

    const target = await describeTarget(supabase, userId, sessionId);
    await writeAuditLog(
      supabase,
      actorId,
      "schedule",
      "add_checkin",
      `後台補登報名：會員 ${target.member}，場次 ${target.session}，狀態 ${status}${
        note ? `，備註「${note.slice(0, 60)}」` : ""
      }`
    );

    revalidateRoster();
    return jsonOk({
      checkin_id: (data as { checkin_id?: string } | null)?.checkin_id ?? null,
      status,
      revived: Boolean((data as { revived?: boolean } | null)?.revived),
    });
  } catch (err) {
    return jsonInternal("POST /api/admin/training/registrations", err);
  }
}

/**
 * PATCH — 變更單筆報名狀態
 * body: { checkin_id, action: "approve"|"reject"|"revoke", note?: string }
 *
 * approve / reject 走既有 review_checkin（與「待審核」頁同一支 RPC，
 * 分數規則完全一致）；revoke 走 revoke_checkin（會沖銷已發積分）。
 */
export async function PATCH(request: Request) {
  try {
    const auth = await authorizeModule("schedule", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const body = await readJson(request);
    if (!body) return jsonBadJson();

    const checkinId = text(body.checkin_id);
    const action = text(body.action);
    const note = text(body.note).slice(0, 200);

    const fields: Record<string, string> = {};
    if (!isUuid(checkinId)) fields.checkin_id = "報名編號格式錯誤。";
    if (!["approve", "reject", "revoke"].includes(action)) fields.action = "不支援的動作。";
    if (Object.keys(fields).length > 0) return jsonValidation(fields);

    const { data: row } = await supabase
      .from("training_checkins")
      .select("user_id, session_id, status")
      .eq("id", checkinId)
      .maybeSingle();

    if (!row) return jsonNotFound("找不到這筆報名紀錄，可能已被刪除。");

    /*
     * ISSUE-70 缺的另一半：
     * 「待審核」頁的 approve 有擋未來場次（review-checkin/route.ts），
     * 但本頁 PATCH 直接呼叫同一支 review_checkin，而該 RPC 本身沒有
     * 日期判斷——等於從名單頁可以對尚未舉行的場次先發 60 分。
     * 這裡補回與舊路由完全相同的守衛；日期取不到時不擋，
     * 寧可放行也不要讓審核卡死（與既有行為一致）。
     */
    if (action === "approve") {
      const { data: sess } = await supabase
        .from("training_sessions")
        .select("session_date")
        .eq("id", row.session_id as string)
        .maybeSingle();
      const sessionDate =
        (sess as { session_date?: string } | null)?.session_date ?? "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) && sessionDate > todayISO()) {
        return jsonValidation(
          { checkin_id: "場次尚未舉行，無法核可簽到。" },
          "場次尚未舉行，無法核可簽到。"
        );
      }
    }

    if (action === "revoke") {
      const { data, error } = await supabase.rpc("revoke_checkin", {
        p_checkin_id: checkinId,
        p_reason: note || null,
      });
      if (error)
        return rpcError("PATCH revoke_checkin", error);

      const reversed = Number((data as { reversed_points?: number } | null)?.reversed_points ?? 0);
      const target = await describeTarget(supabase, row.user_id as string, row.session_id as string);
      await writeAuditLog(
        supabase,
        actorId,
        "schedule",
        "revoke_checkin",
        `撤銷報名：會員 ${target.member}，場次 ${target.session}，${
          row.status === "approved" ? `退回 ${reversed} 分` : "原狀態非已確認，未退分"
        }${note ? `，原因「${note.slice(0, 60)}」` : ""}`
      );

      revalidateRoster();
      return jsonOk({ status: "rejected", reversed_points: reversed });
    }

    const approve = action === "approve";
    const { error } = await supabase.rpc("review_checkin", {
      p_checkin_id: checkinId,
      p_approve: approve,
      p_admin_note: note || null,
    });
    if (error) return rpcError(`PATCH review_checkin ${action}`, error);

    const target = await describeTarget(supabase, row.user_id as string, row.session_id as string);
    await writeAuditLog(
      supabase,
      actorId,
      "schedule",
      approve ? "approve_checkin" : "reject_checkin",
      `${approve ? "確認" : "駁回"}報名：會員 ${target.member}，場次 ${target.session}，狀態 ${
        row.status
      }→${approve ? "approved" : "rejected"}${note ? `，備註「${note.slice(0, 60)}」` : ""}`
    );

    revalidateRoster();
    return jsonOk({ status: approve ? "approved" : "rejected" });
  } catch (err) {
    return jsonInternal("PATCH /api/admin/training/registrations", err);
  }
}

/**
 * DELETE — 刪除單筆報名（?checkin_id=&reason=）
 * 已確認者會先沖銷積分再刪列，帳本保留正負兩筆。
 */
export async function DELETE(request: Request) {
  try {
    const auth = await authorizeModule("schedule", { write: true });
    if (!auth.ok) return auth.res;
    const { supabase, actorId } = auth;

    const url = new URL(request.url);
    const checkinId = (url.searchParams.get("checkin_id") ?? "").trim();
    const reason = (url.searchParams.get("reason") ?? "").trim().slice(0, 200);

    if (!isUuid(checkinId)) {
      return jsonValidation({ checkin_id: "報名編號格式錯誤。" });
    }

    const { data: row } = await supabase
      .from("training_checkins")
      .select("user_id, session_id, status")
      .eq("id", checkinId)
      .maybeSingle();

    if (!row) return jsonNotFound("找不到這筆報名紀錄，可能已被刪除。");

    const { data, error } = await supabase.rpc("delete_checkin", {
      p_checkin_id: checkinId,
      p_reason: reason || null,
    });
    if (error) return rpcError("DELETE delete_checkin", error);

    const reversed = Number((data as { reversed_points?: number } | null)?.reversed_points ?? 0);
    const target = await describeTarget(supabase, row.user_id as string, row.session_id as string);
    await writeAuditLog(
      supabase,
      actorId,
      "schedule",
      "delete_checkin",
      `刪除報名：會員 ${target.member}，場次 ${target.session}，原狀態 ${row.status}${
        reversed ? `，退回 ${reversed} 分` : ""
      }${reason ? `，原因「${reason.slice(0, 60)}」` : ""}`
    );

    revalidateRoster();
    return jsonOk({ deleted: true, reversed_points: reversed });
  } catch (err) {
    return jsonInternal("DELETE /api/admin/training/registrations", err);
  }
}
