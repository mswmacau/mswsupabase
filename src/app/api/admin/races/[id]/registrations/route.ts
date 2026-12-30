/**
 * /api/admin/races/[id]/registrations — 賽事報名名單 + 彙總（管理員限定）
 *
 * GET ?page=1&size=50&status=submitted
 *   → 200 {
 *       ok:true,
 *       event:{ id, title, start_date, end_date },
 *       page, size, total,
 *       summary:{ registrations, entries, bus_seats, lodging_people, lodging_nights,
 *                 photographer_people, by_status:{…}, by_payment:{…} },
 *       summary_source:"view" | "computed",
 *       registrations:[{ …報名列, needs_photographer?, proof_url, entries:[…] }]
 *     }
 *   · photographer_people：migration-20261221a 未貼 → null（前端顯示「—」，唔係 0）。
 *   · 每列 needs_photographer：未貼 → 鍵省略（前端當「無值」）。
 *
 * 【這是全站唯一會出現姓名的賽事端點】
 * 姓名／電話只在這裡回給已授權的管理員；server log 一律不印個資。
 * 公開頁只能讀 migration-races.sql §4 的四個聚合檢視（不含任何姓名）。
 *
 * 【四個必查安全項】
 *   · 越權：authorizeAdmin()（未設定 400／未登入 401／非管理員 403）。RLS 另有
 *           race_registrations_select_own_or_admin 做第二道。
 *   · IDOR：id 先驗 uuid，再 loadRace() 確認是 series='race' 的賽事；
 *           不存在或屬於別的系列一律 404（不揭露別的模組的 id）。
 *   · 參數：page ≥ 1；size 1–200（預設 50）；status 只接受四個列舉值。
 *           page=0 / page=-1 / size=0 / size=99999 一律 400 且有可讀訊息，
 *           不會全量返回、也不會 500。
 *   · 分頁：強制 .range()，單次最多 200 列。
 *
 * 【付款截圖】私有桶 run-screenshots → createSignedUrls 一次簽一批（1 小時）；
 * 簽名失敗只降級成 null，不讓整個名單 500。
 *
 * 【降級】race_summary 檢視還沒建時，改用有上限（5000 列）的彙總計算，
 * 並在回應標明 summary_source="computed"，管理員看得出數字是怎麼來的。
 *
 * Owner：白客（backend-engineer）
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
  PAGE_MIN,
  PAYMENT_STATUSES,
  PROOF_BUCKET,
  PROOF_URL_TTL,
  RACE_NOT_FOUND_MSG,
  REG_STATUSES,
  SIZE_DEFAULT,
  SIZE_MAX,
  SIZE_MIN,
  dbFail,
  isSchemaMissing,
  loadRace,
  parseIntParam,
} from "@/app/api/admin/races/_shared";

type Ctx = { params: Promise<{ id: string }> };

/** 資料庫原始列（含關聯的 race_entries / race_categories） */
type RawRegistration = {
  id: string;
  event_id: string;
  user_id: string;
  full_name: string;
  phone: string;
  gender: "male" | "female" | null;
  needs_bus: boolean;
  bus_seats: number;
  needs_lodging: boolean;
  lodging_people: number;
  lodging_nights: number;
  payment_proof_path: string | null;
  payment_status: string;
  status: string;
  member_note: string | null;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
  /** 證明圖片已過保留期清除的時間（migration-20261219；未貼時 undefined） */
  proof_purged_at?: string | null;
  /** 付款審核決定時間（migration-20261219；未貼時 undefined） */
  payment_reviewed_at?: string | null;
  /** 需要攝影收費服務（migration-20261221a；未貼時 undefined／null） */
  needs_photographer?: boolean | null;
};

type RawEntry = {
  id: string;
  registration_id: string;
  category_id: string;
  teammate_names: string | null;
};

type RawCategory = {
  id: string;
  name: string;
  day: string;
};

/**
 * migration-20261221a 的 needs_photographer 放尾；未貼時整支查詢 42703／PGRST204
 * → 既有降級改跑 REGISTRATION_COLUMNS_LEGACY（唔含 needs_photographer，每列省略該欄）。
 */
const REGISTRATION_COLUMNS =
  "id,event_id,user_id,full_name,phone,gender,needs_bus,bus_seats," +
  "needs_lodging,lodging_people,lodging_nights,payment_proof_path," +
  "payment_status,status,member_note,admin_note,created_at,updated_at," +
  "proof_purged_at,payment_reviewed_at,needs_photographer";

/** 中間清單：只有 20261219 保留期兩欄、冇 needs_photographer（a 檔未貼時用） */
const REGISTRATION_COLUMNS_NO_PHOTOGRAPHER =
  "id,event_id,user_id,full_name,phone,gender,needs_bus,bus_seats," +
  "needs_lodging,lodging_people,lodging_nights,payment_proof_path," +
  "payment_status,status,member_note,admin_note,created_at,updated_at," +
  "proof_purged_at,payment_reviewed_at";

/** 舊欄位清單：migration-20261219／20261221a 未跑（42703）時降級用 */
const REGISTRATION_COLUMNS_LEGACY =
  "id,event_id,user_id,full_name,phone,gender,needs_bus,bus_seats," +
  "needs_lodging,lodging_people,lodging_nights,payment_proof_path," +
  "payment_status,status,member_note,admin_note,created_at,updated_at";

/**
 * 欄位不存在（migration 未跑）：42703 / PGRST204（或訊息講明 column 不存在）。
 * 命中時退回不含新欄位的查詢，名單照常回（該兩欄一律 null），不是 500。
 */
function isMissingColumn(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "42703" || code === "PGRST204") return true;
  const message =
    "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
  return /column .* does not exist|could not find the .*column/i.test(message);
}

/** 明細一次最多抓幾筆人次（200 人 × 每人最多 8 組 = 1600，留餘裕） */
const ENTRY_LIMIT = 2000;
/** 降級彙總最多掃幾列（超過只會低估，回應會標明 summary_source="computed"） */
const FALLBACK_SCAN_LIMIT = 5000;

export function POST() {
  return jsonMethodNotAllowed();
}

export function PATCH() {
  return jsonMethodNotAllowed();
}

export function DELETE() {
  return jsonMethodNotAllowed();
}

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await authorizeModule("events", { write: false });
    if (!auth.ok) return auth.res;
    const { supabase } = auth;

    const { id } = await ctx.params;
    const eventId = (id ?? "").trim();
    if (!isUuid(eventId)) return jsonValidation({ id: "賽事編號格式錯誤。" });

    /* ── 分頁邊界（測試一定會打這幾個值）──────────────────────── */
    const params = new URL(request.url).searchParams;

    const page = parseIntParam(params.get("page"), 1);
    if (page === null || page < PAGE_MIN) {
      return jsonValidation({ page: "頁碼必須是 1 以上的整數。" });
    }

    const size = parseIntParam(params.get("size"), SIZE_DEFAULT);
    if (size === null || size < SIZE_MIN || size > SIZE_MAX) {
      return jsonValidation({ size: `每頁筆數必須介於 ${SIZE_MIN} 到 ${SIZE_MAX}。` });
    }

    const statusFilter = (params.get("status") ?? "").trim();
    if (statusFilter !== "" && !(REG_STATUSES as readonly string[]).includes(statusFilter)) {
      return jsonValidation({ status: `狀態只接受 ${REG_STATUSES.join("／")}。` });
    }

    const photographerParam = (params.get("photographer") ?? "").trim().toLowerCase();
    const photographerOnly = photographerParam === "1" || photographerParam === "true";
    if (
      photographerParam !== "" &&
      photographerParam !== "0" &&
      photographerParam !== "false" &&
      !photographerOnly
    ) {
      return jsonValidation({ photographer: "攝影服務篩選只接受 1／0 或 true／false。" });
    }

    /* ── IDOR 守門：必須是賽事 ───────────────────────────────── */
    const { row: event, error: guardErr } = await loadRace(supabase, eventId);
    if (guardErr) return dbFail("GET /api/admin/races/[id]/registrations guard", guardErr);
    if (!event) return jsonNotFound(RACE_NOT_FOUND_MSG);

    /* ── 名單主查詢（強制分頁）────────────────────────────────── */
    const from = (page - 1) * size;
    const to = from + size - 1;

    const runListQuery = (cols: string, filterPhoto: boolean) => {
      let q = supabase
        .from("race_registrations")
        .select(cols, { count: "exact" as const })
        .eq("event_id", eventId);
      if (statusFilter !== "") q = q.eq("status", statusFilter);
      if (filterPhoto) q = q.eq("needs_photographer", true).neq("status", "cancelled");
      return q.order("created_at", { ascending: true }).range(from, to);
    };

    let listRes = await runListQuery(REGISTRATION_COLUMNS, photographerOnly);
    if (listRes.error && isMissingColumn(listRes.error)) {
      if (photographerOnly) {
        return jsonValidation({
          photographer: "攝影收費服務篩選尚未啟用（請先執行 migration-20261221a）。",
        });
      }
      // a 檔未貼（needs_photographer）→ 剝走該欄、保留 20261219 兩欄
      listRes = await runListQuery(REGISTRATION_COLUMNS_NO_PHOTOGRAPHER, false);
    }
    if (listRes.error && isMissingColumn(listRes.error)) {
      // 20261219 未跑 → 退回最舊欄位清單（proof_purged_at／payment_reviewed_at 回 null）
      listRes = await runListQuery(REGISTRATION_COLUMNS_LEGACY, false);
    }
    const { data: listData, error: listErr, count } = listRes;

    if (listErr) return dbFail("GET /api/admin/races/[id]/registrations list", listErr);

    const rows = (listData as unknown as RawRegistration[]) ?? [];
    const total = typeof count === "number" ? count : rows.length;

    /* ── 人次 + 組別（兩次批次查詢，不做 N+1）─────────────────── */
    const registrationIds = rows.map((r) => r.id);
    let entries: RawEntry[] = [];

    if (registrationIds.length > 0) {
      const { data: entryData, error: entryErr } = await supabase
        .from("race_entries")
        .select("id,registration_id,category_id,teammate_names")
        .in("registration_id", registrationIds)
        .limit(ENTRY_LIMIT);

      if (entryErr) return dbFail("GET /api/admin/races/[id]/registrations entries", entryErr);
      entries = (entryData as unknown as RawEntry[]) ?? [];
    }

    const categoryIds = Array.from(new Set(entries.map((e) => e.category_id)));
    const categoryMap = new Map<string, RawCategory>();

    if (categoryIds.length > 0) {
      const { data: catData, error: catErr } = await supabase
        .from("race_categories")
        .select("id,name,day")
        .in("id", categoryIds)
        .limit(ENTRY_LIMIT);

      if (catErr) return dbFail("GET /api/admin/races/[id]/registrations categories", catErr);
      for (const c of (catData as unknown as RawCategory[]) ?? []) categoryMap.set(c.id, c);
    }

    /* ── 會員顯示名稱（最佳努力，失敗只降級成 null，方便後台核對詳細名字）─ */
    const userIds = Array.from(new Set(rows.map((r) => r.user_id).filter(Boolean)));
    const displayNameMap = new Map<string, string | null>();
    if (userIds.length > 0) {
      const { data: profileData, error: profileErr } = await supabase
        .from("profiles")
        .select("id,display_name")
        .in("id", userIds)
        .limit(SIZE_MAX);
      if (!profileErr) {
        for (const p of (profileData as unknown as Array<{ id: string; display_name: string | null }>) ?? []) {
          displayNameMap.set(p.id, p.display_name ?? null);
        }
      }
    }

    /* ── 付款截圖 signed URL（1 小時；失敗只降級成 null）───────── */
    const proofPaths = rows
      .map((r) => r.payment_proof_path)
      .filter((p): p is string => typeof p === "string" && p.length > 0);

    const proofUrlMap = new Map<string, string>();
    if (proofPaths.length > 0) {
      try {
        const { data: signed, error: signErr } = await supabase.storage
          .from(PROOF_BUCKET)
          .createSignedUrls(proofPaths, PROOF_URL_TTL);

        if (signErr) {
          console.warn("[api] 賽事付款截圖簽名失敗（降級為 null）：", signErr.message);
        } else {
          for (const item of signed ?? []) {
            if (item.path && item.signedUrl) proofUrlMap.set(item.path, item.signedUrl);
          }
        }
      } catch (signCatch) {
        console.warn("[api] 賽事付款截圖簽名例外（降級為 null）：", signCatch);
      }
    }

    /* ── 彙總：優先讀檢視，缺檢視時改算 ──────────────────────── */
    const { summary, summarySource } = await buildSummary(supabase, eventId);

    /* ── by_status / by_payment（各一次 head count，最多 8 次）── */
    const byStatus = await countBy(supabase, eventId, "status", REG_STATUSES);
    const byPayment = await countBy(supabase, eventId, "payment_status", PAYMENT_STATUSES);

    return jsonOk({
      event: {
        id: event.id,
        title: event.title,
        start_date: event.event_date,
        end_date: event.end_date,
      },
      page,
      size,
      total,
      summary: {
        ...summary,
        by_status: byStatus,
        by_payment: byPayment,
      },
      summary_source: summarySource,
      registrations: rows.map((r) => ({
        id: r.id,
        full_name: r.full_name,
        display_name: displayNameMap.get(r.user_id) ?? null,
        phone: r.phone,
        gender: r.gender ?? null,
        needs_bus: Boolean(r.needs_bus),
        bus_seats: Number(r.bus_seats ?? 0),
        needs_lodging: Boolean(r.needs_lodging),
        lodging_people: Number(r.lodging_people ?? 0),
        lodging_nights: Number(r.lodging_nights ?? 0),
        // migration-20261221a 未貼（LEGACY 降級）→ 鍵省略（前端當「無值」，唔好扮成 false）
        ...(typeof r.needs_photographer === "boolean"
          ? { needs_photographer: r.needs_photographer }
          : {}),
        payment_status: r.payment_status,
        status: r.status,
        member_note: r.member_note ?? null,
        admin_note: r.admin_note ?? null,
        created_at: r.created_at,
        updated_at: r.updated_at,
        // migration-20261219 未跑 → 一律 null（唔會 undefined）
        proof_purged_at: r.proof_purged_at ?? null,
        payment_reviewed_at: r.payment_reviewed_at ?? null,
        proof_url: r.payment_proof_path ? (proofUrlMap.get(r.payment_proof_path) ?? null) : null,
        entries: entries
          .filter((e) => e.registration_id === r.id)
          .map((e) => {
            const cat = categoryMap.get(e.category_id);
            return {
              id: e.id,
              category_id: e.category_id,
              category_name: cat?.name ?? null,
              day: cat?.day ?? null,
              teammate_names: e.teammate_names ?? null,
            };
          }),
      })),
    });
  } catch (err) {
    return jsonInternal("GET /api/admin/races/[id]/registrations", err);
  }
}

/* =============================================================
 * 內部：彙總
 * ============================================================= */

type SummaryNumbers = {
  registrations: number;
  entries: number;
  bus_seats: number;
  lodging_people: number;
  lodging_nights: number;
  /**
   * 需要攝影收費服務人數（migration-20261221a 的 race_summary.photographer_people）。
   * null＝睇唔到（a 檔未貼／舊 6 欄檢視）→ 前端顯示「—」，唔好扮成 0。
   */
  photographer_people: number | null;
};

type AdminClient = Parameters<typeof loadRace>[0];

async function buildSummary(
  supabase: AdminClient,
  eventId: string
): Promise<{ summary: SummaryNumbers; summarySource: "view" | "computed" }> {
  const VIEW_BASE = "event_id,registrations,entries,bus_seats,lodging_people,lodging_nights";
  const runView = (cols: string) =>
    supabase.from("race_summary").select(cols).eq("event_id", eventId).maybeSingle();

  // a 檔未貼：race_summary 仍然係舊 6 欄版本 → 剝走 photographer_people 再讀（該值回 null）
  let viewRes = await runView(`${VIEW_BASE},photographer_people`);
  if (viewRes.error && isMissingColumn(viewRes.error)) {
    viewRes = await runView(VIEW_BASE);
  }
  const { data, error } = viewRes;

  if (!error && data) {
    const row = data as unknown as SummaryNumbers;
    return {
      summary: {
        registrations: Number(row.registrations ?? 0),
        entries: Number(row.entries ?? 0),
        bus_seats: Number(row.bus_seats ?? 0),
        lodging_people: Number(row.lodging_people ?? 0),
        lodging_nights: Number(row.lodging_nights ?? 0),
        photographer_people:
          typeof row.photographer_people === "number" ? Number(row.photographer_people) : null,
      },
      summarySource: "view",
    };
  }

  if (error && !isSchemaMissing(error)) {
    console.warn("[api] race_summary 讀取失敗（改用即時計算）：", error.message);
  }

  // 降級：檢視不存在 → 掃有上限的列數在 JS 加總（超過上限只會低估）
  const RAW_BASE = "needs_bus,bus_seats,needs_lodging,lodging_people,lodging_nights";
  const runRaw = (cols: string) =>
    supabase
      .from("race_registrations")
      .select(cols)
      .eq("event_id", eventId)
      .neq("status", "cancelled")
      .limit(FALLBACK_SCAN_LIMIT);

  let rawRes = await runRaw(`${RAW_BASE},needs_photographer`);
  let photographerKnown = true;
  if (rawRes.error && isMissingColumn(rawRes.error)) {
    // a 檔未貼 → 唔選 needs_photographer，攝影人數回 null
    photographerKnown = false;
    rawRes = await runRaw(RAW_BASE);
  }
  const { data: raw, error: rawErr } = rawRes;

  if (rawErr) {
    console.error("[api] 賽事彙總降級計算失敗：", rawErr.message);
  }

  let registrations = 0;
  let busSeats = 0;
  let lodgingPeople = 0;
  let lodgingNights = 0;
  let photographerPeople = 0;
  for (const r of (raw as unknown as Array<Record<string, unknown>>) ?? []) {
    registrations += 1;
    if (r.needs_bus) busSeats += Number(r.bus_seats ?? 0);
    if (r.needs_lodging) {
      lodgingPeople += Number(r.lodging_people ?? 0);
      lodgingNights += Number(r.lodging_nights ?? 0);
    }
    if (photographerKnown && r.needs_photographer === true) photographerPeople += 1;
  }

  // 人次：用 inner join 過濾到本場賽事，直接讓 PostgREST 給 count
  const { count: entryCount, error: entryCountErr } = await supabase
    .from("race_entries")
    .select("id,race_registrations!inner(event_id,status)", { count: "exact", head: true })
    .eq("race_registrations.event_id", eventId)
    .neq("race_registrations.status", "cancelled");

  if (entryCountErr) {
    console.error("[api] 賽事人次計數失敗：", entryCountErr.message);
  }

  return {
    summary: {
      registrations,
      entries: typeof entryCount === "number" ? entryCount : 0,
      bus_seats: busSeats,
      lodging_people: lodgingPeople,
      lodging_nights: lodgingNights,
      photographer_people: photographerKnown ? photographerPeople : null,
    },
    summarySource: "computed",
  };
}

/** 逐列舉值做 head count（回傳每個值的筆數；值一定齊全，缺的填 0） */
async function countBy(
  supabase: AdminClient,
  eventId: string,
  column: "status" | "payment_status",
  values: readonly string[]
): Promise<Record<string, number>> {
  const results = await Promise.all(
    values.map(async (value) => {
      const { count, error } = await supabase
        .from("race_registrations")
        .select("id", { count: "exact", head: true })
        .eq("event_id", eventId)
        .eq(column, value);

      if (error) {
        console.warn(`[api] 賽事 ${column}=${value} 計數失敗：`, error.message);
        return [value, 0] as const;
      }
      return [value, typeof count === "number" ? count : 0] as const;
    })
  );

  const out: Record<string, number> = {};
  for (const value of values) out[value] = 0;
  for (const [value, n] of results) out[value] = n;
  return out;
}
