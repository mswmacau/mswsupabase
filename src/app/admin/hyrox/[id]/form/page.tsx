/**
 * src/app/admin/hyrox/[id]/form/page.tsx — 全頁「戶外 HYROX 報名表單與流程編輯器」（Server 外殼）
 *
 * 路由：/admin/hyrox/<eventId>/form
 *
 * 取數：
 *   · 目標場次（含 registration_config／fee_cents／日期地點／收款資訊）
 *   · 其他 HYROX 場次清單（供「從其他場次複製設定」）
 *   · 該場次已報名筆數（刪題／刪方案前的提醒用）
 *
 * 權限：
 *   · authorizeModule("events", { write:false }) → 不是 admin / 模組 none 一律導回列表
 *   · access === "read"（第二級管理員、或等級讀取失敗的 fail-closed 降級）
 *     → 編輯器進唯讀模式：可看、可預覽，但沒有儲存鈕
 *
 * 寫入：一律走 POST /api/admin/hyrox/events（沿用 Wave 3 端點，本檔不碰 API）
 *
 * 為什麼目標場次也從 getHyroxEvents() 拿而不是另開查詢：
 *   該函式已經處理「registration_config 欄位可能不存在（migration 未貼）」
 *   的降級（hasColumn 探測），另外開一條 select 會多一份同樣的探測邏輯，
 *   而且很容易忘記處理 42703。一次取全部再 find，成本可忽略（後台 ≤200 場）。
 */

import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { authorizeModule } from "@/lib/admin-guard";
import { getHyroxEvents } from "@/lib/queries";
import { publicAssetUrl } from "@/lib/assets";
import {
  buildDefaultRegistrationConfig,
  resolveRegistrationConfig,
} from "@/lib/hyrox-form-config";
import type { HyroxEvent } from "@/lib/types";
import {
  HyroxFormBuilder,
  type BuilderEventSummary,
} from "./HyroxFormBuilder";

export const dynamic = "force-dynamic";

type PageProps = { params: Promise<{ id: string }> };

/** 編輯器入口一定要有可回列表的路徑 */
const LIST_HREF = "/admin/events?tab=hyrox";

/** 一次取全部 HYROX 場次（含 archived），目標場次也在裡面 */
async function loadEvents(): Promise<HyroxEvent[]> {
  return getHyroxEvents({ includeArchived: true });
}

function findEvent(events: HyroxEvent[], id: string): HyroxEvent | null {
  return events.find((e) => e.id === id) ?? null;
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { id } = await params;
  const events = await loadEvents();
  const event = findEvent(events, id);
  return {
    title: event
      ? `編輯報名表單｜${event.title}`
      : "編輯報名表單｜找不到場次",
  };
}

export default async function HyroxFormEditorPage({ params }: PageProps) {
  const { id } = await params;

  // write:false —— 唯讀管理員也要能看這頁，所以不能要求 write
  const auth = await authorizeModule("events", { write: false });
  if (!auth.ok) {
    // 未登入／非 admin／模組 none：一律回活動列表（那頁自己會顯示拒訪卡）
    redirect(LIST_HREF);
  }
  const readOnly = auth.access !== "full";

  const events = await loadEvents();
  const event = findEvent(events, id);
  if (!event) notFound();

  // 已有報名紀錄 → 刪題／刪方案前要提醒（歷史資料不會被抹除，但新報名者看不到）
  const { count: registrationCount, error: countError } = await auth.supabase
    .from("event_registrations")
    .select("id", { count: "exact", head: true })
    .eq("event_id", id)
    .eq("status", "registered");

  if (countError) {
    console.error(
      `[admin/hyrox/form] 報名筆數讀取失敗（event=${id}）：${countError.message}`
    );
  }

  const initialConfig = resolveRegistrationConfig(
    event.registration_config,
    event.fee_cents
  );

  const otherEvents: BuilderEventSummary[] = events
    .filter((other) => other.id !== event.id)
    .map((other) => ({
      id: other.id,
      title: other.title,
      eventDate: other.event_date,
      feeCents: other.fee_cents ?? 0,
      // 尚未自訂（null）的場次照樣列出來，但標成「沿用系統預設」
      config: other.registration_config
        ? resolveRegistrationConfig(other.registration_config, other.fee_cents)
        : null,
    }));

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <Link
          href={LIST_HREF}
          className="inline-flex min-h-11 items-center gap-1 font-semibold text-white/60 transition hover:text-white"
        >
          <ChevronLeft size={15} /> HYROX 場次列表
        </Link>
        <span className="text-white/25">/</span>
        <span className="min-w-0 truncate font-semibold text-white/45">
          報名表單編輯器
        </span>
      </div>

      <HyroxFormBuilder
        event={{
          id: event.id,
          title: event.title,
          eventDate: event.event_date,
          startTime: event.start_time,
          location: event.location,
          feeCents: event.fee_cents ?? 0,
          status: event.status,
          paymentQrUrl: publicAssetUrl(event.payment_qr_path),
          paymentPhone: event.payment_phone,
          paymentNote: event.payment_note,
        }}
        initialConfig={initialConfig ?? buildDefaultRegistrationConfig(event.fee_cents ?? 0)}
        otherEvents={otherEvents}
        readOnly={readOnly}
        registrationCount={registrationCount ?? 0}
      />
    </div>
  );
}
