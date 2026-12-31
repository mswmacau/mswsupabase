import type { CSSProperties, ReactNode } from "react";
import { Fragment } from "react";
import Link from "next/link";
import { ArrowRight, ChevronLeft, ChevronRight, Trophy } from "lucide-react";
import { BrandIntro } from "@/components/BrandIntro";
/* 首頁圖片輪播：資料由後台 /admin/slides 維護（表 public.home_slides） */
import { SlideCarousel } from "@/components/home/SlideCarousel";
import { getActiveSlides } from "@/lib/home-slides";
import {
  getAvailableMonths,
  getCachedMonthlyLeaderboard,
  getCachedSiteStats,
  getClassNamesByColor,
  getHyroxEvents,
  getPointRules,
  getRaceEventsForMonth,
  getScheduleLegend,
  getScheduleMonth,
  getSiteBlocks,
  getSiteContent,
  getSiteTheme,
  shiftISODate,
  type CalendarRaceRow,
} from "@/lib/queries";
import { ScheduleCalendar } from "@/components/schedule/ScheduleCalendar";
import {
  buildMonthDays,
  macauTodayISO,
  sessionRowToView,
  sortSessionViews,
  type ScheduleCta,
  type ScheduleSessionView,
  type ScheduleStatus,
} from "@/components/schedule/schedule-utils";
import type { HyroxEvent } from "@/lib/types";
import { RULES } from "@/lib/config";
import type { BlockId, SiteBlock } from "@/lib/content";
import { pickImagePair, publicAssetUrl } from "@/lib/assets";
import {
  currentMonth,
  formatKm,
  monthLabel,
} from "@/lib/utils";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { getCurrentProfile } from "@/lib/supabase/server";
/* 首頁「賽事推廣帶」：資料層是 src/app/races/_data.ts 的暫時實作，
   第二階段換成 @/lib/races 時這一支 import 完全不用改。
   沒有賽事時 getPromoRace() 回 null，RacePromoBand 整塊不渲染。 */
import { getPromoRace } from "./races/_data";
import { RacePromoBand } from "./races/_components/RacePromoBand";

/* ===== 首頁動效（只喺首頁掛載，唔影響其他頁） ===== */
import "./home-fx.css";
/* ===== 公開頁視覺層級語彙（色帶 / 抬頭節奏 / 卡片三級 / 數字主次 / 觸控 44px） =====
 * 刻意唔放進 globals.css：/training、/events、/leaderboard 已各自優化過，
 * 呢份檔只會喺有 import 佢嘅路由載入。 */
import "./public-ui.css";
import { ScrollProgress } from "@/components/fx/home/ScrollProgress";
import { BackToTop } from "@/components/fx/home/BackToTop";
import { RevealHome } from "@/components/fx/home/RevealHome";
import { MarqueeBoost } from "@/components/fx/home/MarqueeBoost";
import { HoverFx } from "@/components/fx/home/HoverFx";
import { ScrubText } from "@/components/fx/home/ScrubText";
import { DriftWord } from "@/components/fx/home/DriftWord";
/** E05 Hero 背景圖單層視差：沿用 useRafScroll，零依賴、冇新增 scroll listener */
import { HeroParallax } from "@/components/fx/home/HeroParallax";
import { StatCountUp } from "@/components/fx/home/StatCountUp";

export const dynamic = "force-dynamic";

/**
 * 首頁區塊的固定渲染順序（站主指定）。
 *
 * 為什麼不再用 `site_blocks.order` 排序：DB 的 order 是舊次序（about 緊隨
 * stats、programs 在 reasons 之前）。這裡以站主的指定為準，改由本常數決定
 * 順序；**後台的 visible 仍然有效**（隱藏某個區塊照樣即時消失）。
 *
 * 2026-11 改版：站主要求「頁面重要的往上移」，`programs`（兩大核心活動）與
 * `disciplines`（各類訓練項目）已整段下架，故不在本表內。`BlockId` 型別仍
 * 保留這兩個 id（後台 site_blocks 的資料未變、也不該為了前台改 schema），
 * 所以這裡改用子集型別 `HomeBlockId`，避免 `sections` 對照表被迫塞入已刪除
 * 的區塊。
 *
 * 註：「本月場次」不是 BlockId（DB 沒有這個 id，加進去要改 schema），
 * 它由下方的 scheduleAfterId 掛在統計帶之後。
 */
const HOME_SECTION_ORDER = [
  "hero",
  "stats",
  "ranking",
  "reasons",
  "about",
  "cta",
] as const;

type HomeBlockId = (typeof HOME_SECTION_ORDER)[number];

const isHomeBlockId = (id: BlockId): id is HomeBlockId =>
  (HOME_SECTION_ORDER as readonly BlockId[]).includes(id);

/**
 * H-03 reveal 交錯延遲。
 * 純 CSS 變數、server 端就輸出，唔涉及任何 client state，所以冇 hydration 風險。
 */
function fxDelay(seconds: number): CSSProperties {
  return { "--fx-d": `${seconds}s` } as CSSProperties;
}

/* =====================================================================
 * 首頁月曆的「月份切換」（2026-11-28）
 *
 * 站主：「首頁日曆看不到 12 月的 HYROX」——12 月沒有已發布班表時，
 * 可選月份原本只來自 training_months，於是整塊月曆退回降級卡。
 * 現在的可達月份 = 班表月份 ∪ HYROX 月份，並可用 `?y=&m=` 指定，
 * 標題右側給兩顆純圖示的上一月／下一月。
 * ===================================================================== */

type YearMonth = { year: number; month: number };

/** 月份查詢參數：`?y=2026&m=12`（或等價的 `?month=2026-12`） */
type MonthParams = {
  y?: string | string[];
  m?: string | string[];
  month?: string | string[];
};

/**
 * `?y=2026&m=12` 或 `?month=2026-12` → { year, month }；
 * 非法或超出範圍回 null（不 throw）。
 *
 * ⚠️ 這是 `src/app/events/page.tsx` 同名函式的**複製**，刻意不抽成共用模組：
 * 本輪禁區是「不改 /events」，抽檔就必須動它的 import 與呼叫點。
 * 兩邊的解析口徑（含 `?month=` 別名、2024–2100 範圍）必須一致，
 * 日後改一邊請同步改另一邊，否則同一組網址在兩頁行為不同。
 */
function parseYearMonth(params: MonthParams): YearMonth | null {
  const pick = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;

  const rawMonth = pick(params.month);
  const alias =
    rawMonth && /^\d{4}-\d{1,2}$/.test(rawMonth) ? rawMonth : null;

  const rawY = alias ? alias.slice(0, 4) : pick(params.y);
  const rawM = alias ? alias.slice(5) : pick(params.m);
  if (!rawY || !rawM) return null;

  const year = Number(rawY);
  const month = Number(rawM);
  if (!Number.isInteger(year) || !Number.isInteger(month)) return null;
  if (year < 2024 || year > 2100 || month < 1 || month > 12) return null;

  return { year, month };
}

/** 首頁月份切換的網址（首頁沒有其他 query 參數要保留） */
function homeMonthHref(ym: YearMonth): string {
  return `/?y=${ym.year}&m=${ym.month}`;
}

/* =====================================================================
 * 首頁月曆要併入 HYROX 付費場與賽事（站主 2026-11-22）
 *
 * 站主原話：「日曆，請你主頁的也要是完整版，而且日曆中我看不到 hyrox
 * 比賽的顯示，請修正」。
 * 所以首頁月曆不再只有班表堂，而是與 /events 同一個口徑：
 *   班表堂（training_sessions）
 *   ∪ HYROX 付費場（events.series = 'hyrox'）
 *   ∪ 賽事（events.series = 'race'，多日賽事每天各一格）
 *
 * 【為什麼把 /events 的兩個函式複製過來】
 *   本輪禁區是「不改 /events」。若抽成共用模組，就必須同時改 /events 的
 *   import 與呼叫點，超出範圍。下面兩支是 `src/app/events/page.tsx` 的
 *   `hyroxToView` / `raceToViews` **鏡像**：CTA 文案、顏色語意、多日展開規則
 *   必須一致。⚠️ 日後改動 /events 那兩支時，請同步改這裡（反之亦然），
 *   否則首頁與活動頁的月曆會各講一套。
 * ===================================================================== */

/**
 * HYROX 付費場次 → 月曆格要的形狀（鏡像 /events 的 hyroxToView）。
 *
 * CTA 分三種（/hyrox/register 只認「下一個 upcoming 場次」，不讀 ?event=）：
 *   已過期 → 看場次詳情 /hyrox/[id]
 *   未登入 → /login?next=/hyrox/register?event=<id>（登入後回到報名頁）
 *   已登入 → /hyrox/register?event=<id>
 */
function hyroxHomeToView(
  event: HyroxEvent,
  todayISO: string,
  isLoggedIn: boolean
): ScheduleSessionView {
  const date = event.event_date ?? "";
  const isPast = date !== "" && date < todayISO;
  const registerHref = `/hyrox/register?event=${event.id}`;

  let cta: ScheduleCta | null;
  if (isPast) {
    // 已結束的付費場：不給報名 CTA，改成回顧頁（該頁自己會寫「已結束」）
    cta = { label: "查看活動回顧", href: `/hyrox/${event.id}` };
  } else {
    // 2026-11-29 工單 §六-2：未登入也直通報名頁（「立即報名」），
    // 由 /hyrox/register 自己帶 ?next= 導去登入再回同一場。
    cta = { label: "立即報名", href: registerHref };
  }

  return {
    id: event.id,
    kind: "hyrox",
    title: event.title,
    date,
    startTime: event.start_time ? event.start_time.slice(0, 5) : null,
    endTime: event.end_time ? event.end_time.slice(0, 5) : null,
    colorKey: null,
    coachName: null,
    location: event.location ?? null,
    capacity: event.capacity ?? null,
    status: "open",
    paid: true,
    feeCents: event.fee_cents ?? null,
    cta,
  };
}

/**
 * 賽事 → 月曆格要的形狀（鏡像 /events 的 raceToViews）。
 *
 * 【多日賽事每一天各產生一筆】11/20–11/22 的賽事要在三個格子都出現，
 * 只標第一天會讓人以為 21、22 號沒事。三筆的 id 相同，所以月曆的
 * React key 一定要帶 `date`（ScheduleCalendar 用 `${kind}-${id}-${date}`）。
 *
 * 【CTA 只有兩種，都不導向報名】已結束（以**最後一天**判斷）→ 查看賽事回顧；
 * 未結束 → 查看賽事。兩者都連 /races/[id]。
 *
 * 【paid 一律 false】`paid` 的語意是「HYROX 付費場」，會影響「需付費」徽章
 * 與付費統計；賽事不是付費場，不能混進去。
 */
function raceHomeToViews(
  event: CalendarRaceRow,
  todayISO: string
): ScheduleSessionView[] {
  const start = event.event_date;
  if (!start) return [];

  // end_date 早於 event_date（或等於）都視為單日賽事，不讓髒資料把日期倒著展開
  const end = event.end_date && event.end_date > start ? event.end_date : start;
  const ended = end < todayISO;

  const cta: ScheduleCta = ended
    ? { label: "查看賽事回顧", href: `/races/${event.id}` }
    : { label: "查看賽事", href: `/races/${event.id}` };

  const status: ScheduleStatus = event.status === "open" ? "open" : "closed";

  const views: ScheduleSessionView[] = [];
  let cursor = start;
  // 上限 60 天：end_date 若被打成 2099 年，也不至於把整個月曆灌爆
  for (let i = 0; i < 60; i += 1) {
    views.push({
      id: event.id,
      kind: "race",
      title: event.title,
      date: cursor,
      startTime: event.start_time ? event.start_time.slice(0, 5) : null,
      endTime: event.end_time ? event.end_time.slice(0, 5) : null,
      colorKey: null,
      coachName: null,
      location: event.location ?? null,
      capacity: null,
      status,
      paid: false,
      feeCents: event.fee_cents ?? null,
      cta,
    });
    if (cursor >= end) break;
    cursor = shiftISODate(cursor, 1);
  }

  return views;
}

/**
 * T-5：hero 描述改讀 DB 單一字串（site_content.hero.desc）。
 * 基線將月度目標公里數以 font-semibold text-white 強調（原本喺 JSX
 * 插值 RULES.MONTHLY_GOAL_KM），DB 無值回落 DEFAULT_* 嗰陣照樣包
 * span，渲染與基線一致；後台若改寫咗個數字或者刪咗，就原樣輸出、
 * 唔標強調（後台想改標點都得）。
 */
function renderHeroDesc(desc: string, goalKm: number) {
  // ISSUE-16：目標公里數改由呼叫端傳入（讀 DB），不再用寫死常數
  const goal = String(goalKm);
  const idx = desc.indexOf(goal);
  if (idx < 0) return desc;
  return (
    <>
      {desc.slice(0, idx)}
      <span className="font-semibold text-white">{goal}</span>
      {desc.slice(idx + goal.length)}
    </>
  );
}

export default async function HomePage({
  searchParams,
}: {
  /**
   * ⚠️ **必須 optional**：`src/app/preview/page.tsx` 直接 `<HomePage />`
   * 呼叫（無 props）。改成必填會讓 /preview 的 TS 檢查失敗。
   */
  searchParams?: Promise<{ y?: string; m?: string }>;
}) {
  const month = currentMonth();
  // T-5 / T-20：首頁文案與區塊設定改讀 DB（site_content / site_blocks），
  // DB 無值時回落 DEFAULT_*（逐字等於原有硬編碼，沙箱渲染與基線一致）。
  const [stats, leaders, profile, theme, content, blocks, slides, promoRace] =
    await Promise.all([
      getCachedSiteStats(),
      getCachedMonthlyLeaderboard(month, 5),
      getCurrentProfile(),
      getSiteTheme(),
      getSiteContent(),
      getSiteBlocks(),
      getActiveSlides(),
      // 賽事推廣帶：與上面幾支並行，不增加一個序列化的 DB round trip
      getPromoRace(),
    ]);

  /*
   * ISSUE-16：月度目標等積分規則改讀 DB（後台改了就生效）。
   * 刻意不塞進上面那個 Promise.all——多一個元素會讓 TS 的 tuple 推斷變成
   * any[]，連帶整頁型別失守；而 getPointRules 本身有 60 秒快取，
   * 這一個 await 的實際成本接近零。
   */
  const pointRules = await getPointRules();

  /* ---------- 首頁「本月場次」日曆（B4 版本 1 → 2026-11 完整版）----------
   * 站主要求「主頁同活動頁都可以放」：首頁放日曆，讓第一次進站的人不用
   * 先找到「活動」頁才看得到班表。
   * 資料全部走 /events 同一批 cached getter（HYROX 亦同一個查詢函式），
   * 所以兩邊的月份、圖例、顏色、HYROX／賽事內容不會各講一套。
   *
   * 2026-11 站主：「主頁的也要是完整版，而且日曆中我看不到 hyrox 比賽」：
   *   ① 移除 compact（圖例全文、手機 pill 改完整標籤）
   *   ② 併入 HYROX 付費場與賽事（見上面的 hyroxHomeToView / raceHomeToViews）
   */
  const todayISO = macauTodayISO();
  const [
    availableMonths,
    legend,
    classesByColor,
    // 含 archived（往期回顧場），draft 在下面過濾掉，不能外洩。
    // 首頁是 force-dynamic，用得到讀 cookie 的版本；/events 亦係同一支。
    hyroxAll,
  ] = await Promise.all([
    getAvailableMonths(),
    getScheduleLegend(),
    getClassNamesByColor(),
    getHyroxEvents({ includeArchived: true }),
  ]);

  /** 優先顯示「含今天」的可達月份，沒有就退回最新可達月份 */
  const todayYearMonth: YearMonth = {
    year: Number(todayISO.slice(0, 4)),
    month: Number(todayISO.slice(5, 7)),
  };

  /**
   * 可達月份 = 班表月份 ∪ HYROX 月份（本輪**不含**賽事月份，賽事仍照舊只鋪
   * 在「顯示月份」那一格，不影響可切範圍）。
   *
   * 為什麼要併 HYROX：2026-12 只有 HYROX 場次、班表還沒發布，
   * `getAvailableMonths()` 不會回 12 月 → 使用者永遠切不到、也看不到 12/16 那場。
   * 這裡只加「非 draft 且已有 event_date」的場次（日期待定的場次貢獻不了月份）。
   */
  const reachable: YearMonth[] = [
    ...availableMonths.map((m) => ({ year: m.year, month: m.month })),
    ...hyroxAll
      .filter((e) => e.status !== "draft" && e.event_date)
      .map((e) => ({
        year: Number(e.event_date!.slice(0, 4)),
        month: Number(e.event_date!.slice(5, 7)),
      })),
  ]
    .filter(
      (m, i, arr) =>
        arr.findIndex((x) => x.year === m.year && x.month === m.month) === i
    )
    .sort((a, b) => a.year - b.year || a.month - b.month);

  /**
   * `?? {}` 是必要的：`/preview` 直接 `<HomePage />` 呼叫，這裡收到的是
   * `undefined`（不是空物件）。**不要**寫成 `const { y, m } = await searchParams`
   * ——解構 undefined 會 TypeError，只有管理員預覽頁會 500。
   * `parseYearMonth({})` 走 `pick()` 的空值保護回 null，安全。
   */
  const params: MonthParams = (await searchParams) ?? {};
  const requested = parseYearMonth(params);
  const isReachable = (ym: YearMonth) =>
    reachable.some((m) => m.year === ym.year && m.month === ym.month);

  /**
   * 顯示月份：?y/?m（必須在可達月份內）→ 含今天的月份（若可達）
   * → 可達月份的最後一個 → 都沒有則 null（走原本的降級卡）。
   *
   * 刻意不用 `Array.prototype.at()`：tsconfig 的 lib 含 esnext，tsc 不會報錯，
   * 但舊版微信內建瀏覽器（X5）沒有這個方法，而這段是在 server component 跑
   * → 會直接讓首頁 500。用索引取最後一個，並先判長度（空陣列保護）。
   */
  const display: YearMonth | null =
    (requested && isReachable(requested) ? requested : null) ??
    (isReachable(todayYearMonth) ? todayYearMonth : null) ??
    (reachable.length > 0 ? reachable[reachable.length - 1] : null);

  // 班表與賽事都要「顯示月份」才查得到，所以兩支並行、放喺月份決定之後
  const monthQueries = display
    ? await Promise.all([
        getScheduleMonth(display.year, display.month),
        getRaceEventsForMonth(display.year, display.month),
      ])
    : null;
  /**
   * HYROX-only 月份（例如 2026-12）這裡必然是 null —— 沒有已發布班表。
   * **這不是「不要渲染月曆」的理由**：下面的渲染條件看的是 homeDays，
   * 不是 homeSchedule，否則就看不到該月的 HYROX 場次。
   */
  const homeSchedule = monthQueries ? monthQueries[0] : null;
  const monthRaces: CalendarRaceRow[] = monthQueries ? monthQueries[1] : [];

  const displayKey = display
    ? `${display.year}-${String(display.month).padStart(2, "0")}`
    : null;

  /**
   * 當月要畫上日曆的 HYROX 場次。過濾口徑與 /events 的 hyroxInMonth 完全一致：
   * 排除 draft、必須有 event_date、且屬於顯示月份（含 archived）。
   */
  const hyroxInMonth = displayKey
    ? hyroxAll.filter(
        (e) =>
          e.status !== "draft" &&
          e.event_date !== null &&
          e.event_date.slice(0, 7) === displayKey
      )
    : [];

  const classViews: ScheduleSessionView[] = homeSchedule
    ? homeSchedule.sessions.map((row) => sessionRowToView(row, todayISO))
    : [];
  const hyroxViews: ScheduleSessionView[] = hyroxInMonth.map((e) =>
    // 首頁有 profile，所以 CTA 可以照登入狀態分岔（同 /events 一樣）
    hyroxHomeToView(e, todayISO, Boolean(profile))
  );
  // 賽事不受「班表是否發布」影響，一律鋪上去；跨月賽事由
  // getRaceEventsForMonth 的多日展開保證，buildMonthDays 只會把當月的日子排進格。
  const raceViews: ScheduleSessionView[] = monthRaces.flatMap((e) =>
    raceHomeToViews(e, todayISO)
  );

  const homeDays = display
    ? buildMonthDays({
        year: display.year,
        month: display.month,
        // homeSchedule 為 null 時 classViews 是空陣列，月曆只剩 HYROX／賽事
        sessions: sortSessionViews([...classViews, ...hyroxViews, ...raceViews]),
        todayISO,
      })
    : [];

  /* 月份切換：在可達月份之間走；不可切時渲染 disabled 的 <button>。 */
  const displayIndex = display
    ? reachable.findIndex((m) => m.year === display.year && m.month === display.month)
    : -1;
  const prevMonth: YearMonth | null =
    displayIndex > 0 ? reachable[displayIndex - 1] : null;
  const nextMonth: YearMonth | null =
    displayIndex >= 0 && displayIndex < reachable.length - 1
      ? reachable[displayIndex + 1]
      : null;

  /* 2026-11：hero 右欄（含「下一場定期訓練」卡與倒數）已下架——場次資訊在
     下方「本月場次」日曆與 /training 已有，屬重複。倒數目標時刻
     （countdownTargetISO）與 Countdown 用法一併移除。 */
  const isLoggedIn = Boolean(profile);

  // Hero 背景圖（後台設定）：有則顯示並覆上黑色遮罩，無則維持預設漸層 + 網格
  // 需求 2：手機版（4:3）與桌面版（16:9）是兩張圖。用「兩層 div + CSS 斷點」
  // 切換而不是 JS：無 JS、無 hydration 也正確，且只有對應寬度那一層會下載。
  // 手機版路徑不存在（migration 未跑／管理員只傳了桌面版）→ 完全退回單層舊行為。
  const heroBgPair = pickImagePair(theme.hero_bg_path, theme.hero_bg_mobile_path);
  const heroBgUrl = publicAssetUrl(heroBgPair.src);
  const heroBgMobileUrl = publicAssetUrl(heroBgPair.mobileSrc);
  const heroOverlayOpacity = theme.hero_overlay_opacity;
  const logoUrl = publicAssetUrl(theme.logo_path);

  const HOME_DISCIPLINES = [
    {
      no: "01",
      title: "街健基礎力量",
      en: "CALISTHENICS STRENGTH",
      color: "#639922",
      desc: "引體向上、雙槓臂屈伸與核心控制，打造紮實自重力量底座。",
      href: "/training",
    },
    {
      no: "02",
      title: "街健花式動態",
      en: "FREESTYLE & SKILLS",
      color: "#1D9E75",
      desc: "雙力臂、俄式挺身、前水平等高階街頭健身動作系統訓練。",
      href: "/training",
    },
    {
      no: "03",
      title: "HYROX 專項訓練",
      en: "ENGINE / POWER / FOUNDATION",
      color: "#EF9F27",
      desc: "官方認證場館課表，全面強化 8 大功能站與轉場配速。",
      href: "/hyrox",
    },
    {
      no: "04",
      title: "Running Club",
      en: "MONTHLY 300KM CLUB",
      color: "#378ADD",
      desc: "社區約跑與月度里程挑戰，每一公里累積積分換獎賞。",
      href: "/run",
    },
    {
      no: "05",
      title: "HYROX Elite / 內訓",
      en: "ELITE SQUAD",
      color: "#534AB7",
      desc: "針對澳門與大灣區 HYROX 賽事的高強度比賽節奏模擬。",
      href: "/races",
    },
    {
      no: "06",
      title: "戶外 HYROX 專場",
      en: "OUTDOOR CHALLENGE",
      color: "#F9761F",
      desc: "走出室內、真實戶外體能對決，團隊接力與個人實戰測試。",
      href: "/hyrox",
    },
  ] as const;

  /**
   * 輪播有冇實際可顯示嘅圖（與 SlideCarousel 內部同一套過濾：組不出公開網址就當冇）。
   * 用途：輪播本身會回 null，但外面嗰層留白容器仍然會佔高度，
   * 所以要喺呢邊先判斷，冇圖就整塊（連留白）都唔渲染。
   */
  const hasSlides = slides.some((slide) => Boolean(publicAssetUrl(slide.path)));

  // H-15 背景漂移大字：用既有品牌字串做裝飾（aria-hidden，唔新增文案）。
  // T-4：英文名改讀 site_theme.brand_name_en（Nav/Footer 同源），回落 BRAND.nameEn。
  const driftText = `${theme.brand_name_en} ・ ${theme.brand_name_en}`;

  const statItems = [
    {
      value: formatKm(stats.total_km),
      unit: "km",
      label: "累積跑步里程",
      accent: true,
    },
    { value: String(stats.members), unit: "人", label: "MSW 會員", accent: false },
    {
      value: String(stats.total_sessions),
      unit: "場",
      label: "已開訓練場次",
      accent: false,
    },
    {
      value: String(pointRules.monthlyGoalKm),
      unit: "km",
      label: "月度跑步目標",
      accent: false,
    },
  ];

  // T-5：跑馬燈字改讀 site_content.marquee（固定 6 項，編號 01/02/03 依索引產生）
  const marqueeItems = content.marquee;
  const features = content.features.map((f, i) => ({
    no: String(i + 1).padStart(2, "0"),
    title: f.title,
    desc: f.desc,
  }));

  // T-20：site_blocks.home 只決定 visible；渲染順序改由 HOME_SECTION_ORDER
  // （站主指定）決定，理由見該常數的註解。
  // 2026-11：DB 的 site_blocks 仍留著 programs／disciplines 兩個 id（後台資料
  // 未改），這裡用 isHomeBlockId 把它們濾掉，否則會渲染出 undefined 造成空白。
  const orderedBlocks = blocks.home
    .filter(
      (b): b is SiteBlock & { id: HomeBlockId } =>
        b.visible && isHomeBlockId(b.id)
    )
    .sort(
      (a, b) =>
        HOME_SECTION_ORDER.indexOf(a.id) - HOME_SECTION_ORDER.indexOf(b.id)
    );

  /** 「本月場次」緊接統計帶之後；統計帶若被後台隱藏，退回接在第一個區塊之後 */
  const scheduleAfterId: HomeBlockId | undefined = orderedBlocks.some(
    (b) => b.id === "stats"
  )
    ? "stats"
    : orderedBlocks[0]?.id;

  /* ============ 首頁 6 個區塊（T-20：visible 由 site_blocks 決定，
     渲染順序由 HOME_SECTION_ORDER 決定） ============ */

  const heroSection = (
    <section
      className="pub-shell pub-band-0 relative overflow-hidden border-b border-ink-line"
      data-fx-hero
    >
      {heroBgUrl && (
        <>
          {/* E05：背景圖單層視差。JS 冇跑就係原本位置（無 transform）、100% 可見 */}
          <HeroParallax>
            {heroBgMobileUrl ? (
              <>
                <div
                  className="absolute inset-0 hidden bg-center bg-cover md:block"
                  style={{ backgroundImage: `url("${heroBgUrl}")` }}
                />
                <div
                  className="absolute inset-0 bg-center bg-cover md:hidden"
                  style={{ backgroundImage: `url("${heroBgMobileUrl}")` }}
                />
              </>
            ) : (
              <div
                className="absolute inset-0 bg-center bg-cover"
                style={{ backgroundImage: `url("${heroBgUrl}")` }}
              />
            )}
          </HeroParallax>
          <div
            className="absolute inset-0 bg-ink"
            style={{ opacity: heroOverlayOpacity }}
          />
        </>
      )}

      {/* Direction E 競技場俐落光影與紅線幾何（去除 AI 模糊大光球） */}
      <div aria-hidden className="arena-hero-accent pointer-events-none absolute inset-0" />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-vital via-vital-bright/60 to-transparent"
      />
      <div className="clip-notch pointer-events-none absolute -bottom-10 -left-20 h-72 w-72 bg-vital/10" />

      {/* 手工質感：細網格 + 噪點 */}
      <div className="grid-lines absolute inset-0" />
      <div className="noise-overlay" />

      {/* 首頁圖片輪播：主標題之前、導覽列之下。
          包一層 relative z-10 蓋過上面嘅 absolute 裝飾層（.noise-overlay z-1），
          否則輪播會被網格／噪點壓住。
          pt-20 / md:pt-24 讓開 fixed Nav（h-16 / md:h-20，量得 65px / 81px）；
          其餘內距由 SlideCarousel 自己嘅 pt-8 / md:pt-12 提供。輪播根節點自帶
          container-msw，所以唔可以再放進下面嗰個 container-msw 內
          （會變雙層內距、與 h1 不對齊）。
          冇圖時整塊唔渲染，避免留一段空白內距。 */}
      {hasSlides && (
        <div className="relative z-10 pt-20">
          <SlideCarousel slides={slides} />
        </div>
      )}

      <div className="container-msw relative z-10">
        {/* 有輪播時：頂部留白只需做「輪播與大字之間」嘅呼吸空間（Nav 已由上面
            嗰層讓開）。冇輪播時：回落原本嘅 pt-24/md:pt-32/lg:pt-36，靠佢讓開
            fixed Nav，與改動前完全一致。 */}
        <div
          className={`relative pb-10 lg:pb-16 ${
            hasSlides
              ? "pt-4 md:pt-5 lg:pt-6"
              : "pt-24 md:pt-32 lg:pt-36"
          }`}
        >
          {/* 豎排小標籤 */}
          <div className="absolute left-0 top-44 hidden lg:block">
            <span className="vlabel text-white/50">Macau · Est. 2026</span>
          </div>

          {/* Hero 視覺（人形 + 單杠的裝飾 SVG）已於「刪裝飾視覺」一次下架：
              它純屬 aria-hidden 裝飾，手機卻佔 144px、桌面出血到右側壓住日期卡。
              下方背景裝飾層（光暈／網格／噪點）與輪播、h1、CTA 全部保留。 */}
          <div className="relative z-10 lg:pl-14">
            {/* 2026-11 改版（站主要求）：
                ─ 桌面：大標題在左、標語在右，同一列（12 欄切 7／5、底部對齊）。
                ─ 手機：窄屏沒有一列兩欄的空間，標語仍在大標題下方。
                ─ h1 的 lg:-ml-[3vw] lg:w-[112%] 出血設計保留（站主要的大字），
                  但外層兩欄都加了 min-w-0，出血量只吃掉欄距，不會壓到標語、
                  也不會把標語推出視窗右緣。
                ─ 原 hero 右欄（我的帳戶 CTA／上傳跑步紀錄 CTA／下一場定期訓練卡）
                  整塊下架；兩顆 CTA 移到下方一行，入口不消失。 */}
            <div className="lg:grid lg:grid-cols-12 lg:items-end lg:gap-8">
              {/* 標題欄 */}
              <div className="min-w-0 lg:col-span-7">
                {/* Direction E 競技場 HUD 識別標籤 */}
                <div
                  className="mb-3 flex flex-wrap items-center gap-2.5"
                  data-fx-reveal
                  style={fxDelay(0.08)}
                >
                  <span className="eyebrow">MACAU STREET WORKOUT</span>
                  <span className="cinema-hud-badge font-mono">
                    <span
                      aria-hidden
                      className="h-1.5 w-1.5 rounded-full bg-vital-bright"
                    />
                    HYROX OFFICIAL AFFILIATE · EST. 2026
                  </span>
                </div>

                {/* h1 本身就是視覺主標：display-hero 掛在 h1 上，
                    內層 span 只負責換行與顏色（字級／字重由 h1 繼承）。
                    描邊副本改用 data-dup + ::before 產生，避免同一串字
                    在文字節點裡出現兩次（h1.textContent 只會有一份）。 */}
                <h1
                  className="pub-display-hero mt-4 md:mt-5 lg:w-[112%]"
                  data-fx-reveal
                  style={fxDelay(0.18)}
                >
                  <span className="block text-white">
                    {content.hero.title_line1}
                  </span>
                  <span className="relative mt-1 block">
                    {/* 錯位描邊副本：純裝飾，文字由 CSS content 產生 */}
                    <span
                      aria-hidden
                      data-dup={content.hero.title_line2}
                      className="text-outline text-outline-vital absolute left-[0.05em] top-[0.05em] block before:content-[attr(data-dup)]"
                    />
                    <span className="relative block text-vital-bright">
                      {content.hero.title_line2}
                    </span>
                  </span>
                </h1>
              </div>

              {/* 標語欄（= site_content.hero.desc，文案一字未改） */}
              <div className="min-w-0 lg:col-span-5 lg:pb-1">
                <p
                  className="mt-6 break-words text-base leading-relaxed text-white/70 sm:text-lg lg:mt-0"
                  data-fx-reveal
                  style={fxDelay(0.34)}
                >
                  {renderHeroDesc(content.hero.desc, pointRules.monthlyGoalKm)}
                </p>
              </div>
            </div>

            {/* 兩顆 CTA：搬到標題下方一行（文案、類別與登入／未登入兩套分支原樣保留） */}
            <div
              className="mt-6 flex flex-wrap items-center gap-3 md:mt-8"
              data-fx-reveal
              style={fxDelay(0.48)}
            >
              {isLoggedIn ? (
                <>
                  {/* 首屏唯一實心主色 CTA：加大尺寸與字級拉開與次要動作的差距 */}
                  <Link
                    href="/dashboard"
                    className="btn-base btn-vital btn-slab pub-press !px-6 !py-3.5 text-[15px]"
                    data-fx-sheen
                    data-fx-magnet
                  >
                    {content.hero.cta_primary_member} <ArrowRight size={18} />
                  </Link>
                  <Link
                    href="/run"
                    className="btn-base btn-ghost btn-slab"
                    data-fx-sheen
                    data-fx-magnet
                  >
                    {content.hero.cta_secondary_member}
                  </Link>
                </>
              ) : (
                <>
                  <Link
                    href="/signup"
                    className="btn-base btn-vital btn-slab pub-press !px-6 !py-3.5 text-[15px]"
                    data-fx-sheen
                    data-fx-magnet
                  >
                    {content.hero.cta_primary_guest} <ArrowRight size={18} />
                  </Link>
                  <Link
                    href="/events"
                    className="btn-base btn-ghost btn-slab"
                    data-fx-sheen
                    data-fx-magnet
                  >
                    {content.hero.cta_secondary_guest}
                  </Link>
                </>
              )}
            </div>

            {/* 賽事推廣帶（站主要求：hero 內部、標題與標語下方附近、最醒目）。 */}
            <RacePromoBand race={promoRace} />

            {/* Direction E 競技場碼錶數據帶（玻璃金屬質感、三欄關鍵指標） */}
            <div
              className="cinema-telemetry-strip mt-6 grid grid-cols-1 divide-y divide-white/10 rounded-xl sm:grid-cols-3 sm:divide-x sm:divide-y-0 md:mt-8"
              data-fx="tilt"
              data-glare="cobalt"
              data-tilt-max="3"
            >
              <div className="px-4 py-3.5 md:px-5 md:py-4">
                <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-white/55">
                  <span aria-hidden className="h-1.5 w-1.5 bg-vital-bright" />
                  MONTHLY TARGET
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="stat-figure text-2xl text-white md:text-3xl">
                    {pointRules.monthlyGoalKm}
                  </span>
                  <span className="font-mono text-xs font-bold uppercase text-vital-bright">
                    KM / MONTH
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-white/55">
                  月度跑步達標即享 +{pointRules.monthlyBonus} 額外獎分
                </p>
              </div>
              <div className="px-4 py-3.5 md:px-5 md:py-4">
                <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-white/55">
                  <span aria-hidden className="h-1.5 w-1.5 bg-cobalt-bright" />
                  OFFICIAL AFFILIATE
                </div>
                <div className="mt-1.5 text-lg font-black tracking-tight text-white md:text-xl">
                  HYROX 官方認證場館
                </div>
                <p className="mt-1 text-[11px] text-white/55">
                  澳門街頭健身 × 功能體能賽事基地
                </p>
              </div>
              <div className="px-4 py-3.5 md:px-5 md:py-4">
                <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-white/55">
                  <span aria-hidden className="h-1.5 w-1.5 bg-emerald-400" />
                  COMMUNITY ENGINE
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="stat-figure text-2xl text-white md:text-3xl">
                    {formatKm(stats.total_km)}
                  </span>
                  <span className="font-mono text-xs font-bold uppercase text-accent-blue">
                    TOTAL KM
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-white/55">
                  {stats.members} 位會員 · {stats.total_sessions} 場已開訓練
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 跑馬燈：細邊框上下包夾 */}
      <div className="relative z-10 border-y border-white/10 py-3">
        <div className="marquee" aria-hidden>
          {/* H-10：data-fx-marquee 會由 MarqueeBoost 接管（含捲動加速） */}
          <div className="marquee-track" data-fx-marquee>
            {[0, 1].map((copy) => (
              <div key={copy} className="flex shrink-0 items-center">
                {marqueeItems.map((w) => (
                  <span
                    key={`${copy}-${w}`}
                    className="flex items-center whitespace-nowrap px-6 text-[11px] font-semibold uppercase tracking-[0.28em] text-white/55"
                  >
                    {w}
                    <span className="ml-6 inline-block h-1 w-1 rotate-45 bg-vital-bright" />
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );

  const statsSection = (
    <section
      className="pub-shell pub-band-1 relative overflow-hidden border-b border-ink-line"
      data-fx-drift-scope
    >
      <div className="grid-lines absolute inset-0" />
      {/* H-15 背景漂移大字（純裝飾，aria-hidden） */}
      <DriftWord text={driftText} />
      <div className="container-msw relative">
        {/* 數字主次（站主要求：一組數字不要同樣字級排成一列然後都很大）
            ─ 只有「累積跑步里程」用 .pub-figure-primary 當第一眼的主角，
              其餘三項一律 .pub-figure-aux 退成佐證。
            ─ 390：主數字獨佔一行（col-span-3），三項輔助排成一列。
            ─ 1440：12 欄，主數字 6 欄、其餘各 2 欄，並用左側細線分欄。 */}
        <div
          className="grid grid-cols-3 items-end gap-x-3 gap-y-5 py-7 md:grid-cols-12 md:gap-x-6 md:py-14"
          data-fx-seq
        >
          {statItems.map((s, i) => (
            <div
              key={s.label}
              className={`min-w-0 ${
                i === 0
                  ? "col-span-3 md:col-span-6"
                  : "col-span-1 md:col-span-2 md:border-l md:border-white/10 md:pl-5"
              }`}
            >
              <div className="flex items-start gap-1.5">
                {/* H-08 CountUp：終值同原本字串完全一致 */}
                <StatCountUp
                  text={s.value}
                  className={`${i === 0 ? "pub-figure-primary" : "pub-figure-aux"} ${
                    s.accent ? "text-vital-bright" : "text-white"
                  }`}
                />
                <span className="text-accent-blue mt-1.5 shrink-0 text-[10px] font-semibold uppercase tracking-[0.18em] md:text-[11px]">
                  {s.unit}
                </span>
              </div>
              <div className="mt-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/55">
                {s.label}
              </div>
              <div
                className={`mt-2 h-px w-8 bg-white/20 ${
                  i === 0 ? "" : "hidden md:block"
                }`}
              />
            </div>
          ))}
        </div>
        {/*
          ISSUE-23：這三個數字都會排除管理員與測試帳號（排行榜與匯出同一口徑），
          但頁面從來沒說，會員看到「MSW 會員 N 人」會以為與後台名單對不上。
          加一行小字說明口徑，不改數字本身。
        */}
        <p className="-mt-3 pb-5 text-[11px] leading-relaxed text-white/40 md:-mt-8 md:pb-10">
          以上數字只計正式會員與已確認紀錄，不含管理員及測試帳號。
        </p>
      </div>
    </section>
  );

  const aboutSection = <BrandIntro about={content.about} />;

  /* 「超越界限，讓訓練增加驅動力」——2026-11 站主要求把重要區塊往上移，
     刪掉 programs／disciplines 之後，這一塊夾在排行榜與關於我們之間；
     色帶由 band-0 改為 band-2：about 是 BrandIntro（component，固定 band-0），
     原本兩塊相鄰同色，改用最亮的一層讓 ranking(1) → reasons(2) → about(0) 三段都不同。 */
  const reasonsSection = (
    <section
      className="pub-shell pub-band-2 relative border-y border-ink-line"
      data-fx-seq
    >
      <div className="noise-overlay" />
      <div className="container-msw pub-pad relative">
        <div className="pub-head">
          {/* H-13 逐字點亮 scrub（文字內容完全不變，只係拆成逐字 span）。
              可讀的那份由 aria-label 提供，逐字副本是 aria-hidden，
              所以 DOM 文字裡這句話只出現一次。 */}
          <h2
            className="pub-head-title max-w-2xl"
            aria-label="超越界限，讓訓練增加驅動力"
          >
            <ScrubText text="超越界限，讓訓練增加驅動力" />
          </h2>
        </div>

        <div
          className="pub-head-body grid gap-4 md:grid-cols-3"
          data-fx="spotlight-grid"
        >
          {features.map((f) => (
            <div
              key={f.no}
              data-fx="tilt"
              data-tilt-max="6"
              className="cinema-card clip-notch-br group relative flex flex-col justify-between overflow-hidden p-6 md:p-7"
            >
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-vital via-vital-bright/60 to-transparent opacity-80"
              />
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="stat-figure text-4xl text-vital-bright/85 md:text-5xl">
                    {f.no}
                  </span>
                  <span className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-white/35">
                    MSW DRIVE
                  </span>
                </div>
                <h3 className="mt-5 text-xl font-black tracking-tight text-white md:text-2xl">
                  {f.title}
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-white/70">
                  {f.desc}
                </p>
              </div>
              <div className="mt-6 h-px w-12 bg-white/15 transition-all duration-300 group-hover:w-20 group-hover:bg-vital-bright" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );

  const rankingSection = (
    <section
      className="pub-shell pub-band-1 relative border-t border-ink-line"
      data-fx-seq
    >
      <div className="container-msw pub-pad grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <h2 className="pub-head-title">
            <span className="text-accent-blue block text-[0.4em] font-semibold uppercase tracking-[0.22em]">
              {monthLabel(month)}
            </span>
            <span className="block">
              每月累積<mark className="run-mark">跑步</mark>排行榜
            </span>
          </h2>
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-white/70">
            當月經後台確認的跑步里程排序，每月重新起算。
          </p>
          <Link
            href="/leaderboard"
            className="btn-base btn-ghost btn-slab mt-5"
            data-fx-sheen
            data-fx-magnet
          >
            查看完整排行榜 <ArrowRight size={17} />
          </Link>
        </div>

        <div className="lg:col-span-7">
          {leaders.length ? (
            <ol className="space-y-2.5">
              {leaders.map((l, i) => {
                const medal =
                  i === 0
                    ? { text: "text-gold", border: "border-gold/45", glare: "gold" as const }
                    : i === 1
                      ? { text: "text-silver", border: "border-silver/35", glare: "silver" as const }
                      : i === 2
                        ? { text: "text-bronze", border: "border-bronze/35", glare: "bronze" as const }
                        : { text: "text-white/40", border: "border-white/10", glare: undefined };
                return (
                  <li
                    key={`home-leader-${i + 1}`}
                    data-fx="tilt"
                    data-glare={medal.glare}
                    data-tilt-max="4"
                    className={`cinema-card group flex items-center gap-4 rounded-xl px-4 py-3.5 md:gap-5 md:px-5 md:py-4 ${medal.border}`}
                  >
                    <span
                      className={`stat-figure w-10 shrink-0 text-2xl md:w-12 md:text-3xl ${medal.text}`}
                    >
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-base font-bold text-white">
                        {l.name}
                      </div>
                      <div className="mt-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/50">
                        {l.runs} 次提交 · {l.points} 積分
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="stat-figure text-xl text-white md:text-2xl">
                        {formatKm(l.total_km)}
                      </div>
                      <div className="text-accent-blue text-[11px] font-semibold uppercase tracking-[0.22em]">
                        km
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="border-y border-white/10 px-6 py-10 text-center text-sm text-white/70 md:py-14">
              {isSupabaseConfigured
                ? "本月尚無已確認的跑步紀錄，成為第一位上榜者！"
                : "排行榜準備中。"}
            </div>
          )}
        </div>
      </div>
    </section>
  );

  /**
   * 月份切換（純圖示，貼在月曆標題右側）。
   *
   * 不寫可見文字「上一月／下一月」：首頁的月曆標題已經很擠，且 390 寬會把
   * 標題與按鈕擠成兩行。可讀名稱由 aria-label 提供，圖示本身 aria-hidden。
   * 不可切時渲染 disabled 的 `<button>`（不是 `<span>`）：span 不在 Tab 順序、
   * 看起來像按鈕卻點不動，會被正確地判定成壞掉的控制項。
   * 點擊範圍 min-h-11 min-w-11 = 44×44（WCAG 2.5.5）。
   */
  const monthNavButtonClass =
    "inline-flex min-h-11 min-w-11 flex-none cursor-pointer items-center justify-center border border-white/15 text-white/75 transition hover:border-white/40 hover:bg-white/[0.06] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vital-bright";
  const monthNavButtonDisabledClass =
    "inline-flex min-h-11 min-w-11 flex-none cursor-not-allowed items-center justify-center border border-white/10 text-white/25";

  const monthNav = (
    <div className="flex flex-none items-center gap-1">
      {prevMonth ? (
        <Link
          href={homeMonthHref(prevMonth)}
          scroll={false}
          aria-label="上一月"
          className={monthNavButtonClass}
        >
          <ChevronLeft size={16} aria-hidden />
        </Link>
      ) : (
        <button
          type="button"
          disabled
          aria-disabled="true"
          aria-label="上一月"
          className={monthNavButtonDisabledClass}
        >
          <ChevronLeft size={16} aria-hidden />
        </button>
      )}
      {nextMonth ? (
        <Link
          href={homeMonthHref(nextMonth)}
          scroll={false}
          aria-label="下一月"
          className={monthNavButtonClass}
        >
          <ChevronRight size={16} aria-hidden />
        </Link>
      ) : (
        <button
          type="button"
          disabled
          aria-disabled="true"
          aria-label="下一月"
          className={monthNavButtonDisabledClass}
        >
          <ChevronRight size={16} aria-hidden />
        </button>
      )}
    </div>
  );

  /**
   * 「本月場次」——首頁版日曆。
   *
   * 站主原話：「主頁同活動頁面都可以放，請你兩個版本都做俾我睇」。
   * 2026-11 站主再指示：「主頁的也要是**完整版**，而且日曆中我看不到
   * hyrox 比賽的顯示」→ 已移除 compact，並併入 HYROX 付費場與賽事
   * （資料組裝見上方 hyroxHomeToView / raceHomeToViews）。
   *
   * 2026-11-28：可達月份併入 HYROX 月份並加上月份切換（見上方 reachable /
   * display）。渲染條件因此改看 `homeDays`，**不再要求 homeSchedule 存在**——
   * 12 月這種「只有 HYROX、班表未發布」的月份也必須畫出月曆。
   *
   * 位置（站主 2026-02 指定）：緊接在統計帶之後、排行榜之前，
   * 由 render 端的 scheduleAfterId 插入。色帶用 band-0：前一塊統計帶是
   * band-1、後一塊排行榜是 band-1，夾在中間剛好深淺交替（0 → 1 → 1 會連成一片）。
   */
  const scheduleSection = (
    <section className="pub-shell pub-band-0 pub-pad" data-fx-seq>
      <div className="container-msw">
        <div className="pub-head">
          <h2 className="pub-head-title">活動月曆</h2>
        </div>

        <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/70">
          點日期看當日的時間、教練、場地與名額，直接報名。
        </p>

        {display && homeDays.length > 0 ? (
          <div className="mt-6">
            <ScheduleCalendar
              // 換月時重掛載：選中的場次不該跨月沿用
              key={`${display.year}-${display.month}`}
              year={display.year}
              month={display.month}
              days={homeDays}
              legend={legend}
              classesByColor={classesByColor}
              todayISO={todayISO}
              /* 該月完全沒有已發布班表（例如只有 HYROX 場次）時不帶後綴，
                 避免出現「2026 年 12 月班表」這種語意不實的標題。 */
              headingSuffix={homeSchedule ? undefined : ""}
              monthNav={monthNav}
              /* 2026-11-23 站主：手機沿用桌面的整月日曆（不再用逐日議程清單），
                 所以首頁與 /events 現在都是整月，沒有「只列今天之後」的分支。 */
            />
          </div>
        ) : (
          <p className="mt-6 border border-dashed border-white/15 bg-white/[0.02] px-4 py-3 text-sm text-white/65">
            本月班表尚未公布，公布後會出現在這裡。
          </p>
        )}

        {/* 六大訓練項目：手機橫滑卡槽（01–06）、桌面 3 欄立體聚焦卡（暫以 MSW Logo 徽章呈現） */}
        <div className="mt-12 border-t border-white/10 pt-10 md:mt-16 md:pt-12">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <span className="eyebrow">Training Disciplines</span>
              <h3 className="mt-2 text-2xl font-black tracking-tight text-white md:text-3xl">
                六大核心訓練項目
              </h3>
            </div>
            <span className="font-mono text-[11px] text-white/45 md:hidden">
              ← 左右滑動 01–06 →
            </span>
          </div>

          <div
            data-fx="spotlight-grid"
            className="-mx-5 mt-6 flex snap-x snap-mandatory gap-4 overflow-x-auto px-5 pb-3 md:mx-0 md:grid md:grid-cols-3 md:overflow-visible md:px-0 md:pb-0"
          >
            {HOME_DISCIPLINES.map((item) => (
              <Link
                key={item.no}
                href={item.href}
                data-fx="tilt"
                data-tilt-max="6"
                className="cinema-card clip-notch-br group relative flex w-[272px] shrink-0 snap-start flex-col overflow-hidden md:w-auto"
              >
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
                  style={{ backgroundColor: item.color }}
                />
                {/* MSW Logo 預設形象區（待日後補上實拍圖前保持一致專業質感） */}
                <div className="relative flex h-28 items-center justify-between overflow-hidden border-b border-white/10 bg-gradient-to-br from-[#171923] via-[#101116] to-[#0a0a0c] px-5">
                  <div aria-hidden className="grid-lines absolute inset-0 opacity-45" />
                  <span className="relative stat-figure text-3xl text-white/20">
                    {item.no}
                  </span>
                  {logoUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={logoUrl}
                      alt="MSW 街健館"
                      width={64}
                      height={64}
                      decoding="async"
                      className="relative h-14 w-14 object-contain opacity-90 drop-shadow-[0_8px_20px_rgba(0,0,0,0.65)] transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <span className="relative clip-notch flex h-12 w-12 items-center justify-center bg-vital text-xs font-black text-white">
                      MSW
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col p-5">
                  <span
                    className="font-mono text-[10px] font-bold uppercase tracking-[0.18em]"
                    style={{ color: item.color }}
                  >
                    {item.en}
                  </span>
                  <h4 className="mt-1.5 text-lg font-black tracking-tight text-white">
                    {item.title}
                  </h4>
                  <p className="mt-2 text-xs leading-relaxed text-white/65">
                    {item.desc}
                  </p>
                  <span className="mt-auto inline-flex items-center gap-1.5 pt-4 text-xs font-semibold text-white/75 transition group-hover:text-vital-bright">
                    查看場次 <ArrowRight size={14} aria-hidden />
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </div>

        <div className="mt-6">
          <Link href="/events" className="btn-base btn-ghost btn-slab min-h-11">
            看完整班表與顏色對照 <ArrowRight size={16} />
          </Link>
        </div>

        {/* 完賽排行榜入口（站主 2026-11-22：「放到主頁」）。
            放「本月場次」之後、同一色帶內，不新增 band（避免與下一塊
            band-1 連成一片）；文案用既有字串（/hyrox 入口卡同一組），
            不發明新文案。 */}
        <div className="mt-8 card-dark flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between md:p-6">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.22em] text-white/45">
              <Trophy size={14} /> Results
            </p>
            <h3 className="mt-2 break-words text-lg font-black tracking-tight md:text-xl">
              HYROX 完賽排行榜
            </h3>
          </div>
          <Link
            href="/hyrox/results"
            className="btn-base btn-vital btn-slab min-h-11 w-full flex-none sm:w-auto"
          >
            查看完賽排行榜 <ArrowRight size={16} />
          </Link>
        </div>
      </div>
    </section>
  );

  const ctaSection = (
    <section
      className="pub-shell pub-band-1 relative overflow-hidden border-t border-ink-line"
      data-fx-seq
    >
      <div className="grid-lines absolute inset-0" />
      <div
        className="pointer-events-none absolute -bottom-72 -right-24 h-[620px] w-[620px] rounded-full blur-[130px]"
        style={{
          background:
            "radial-gradient(circle, var(--color-vital), transparent 68%)",
          opacity: 0.16,
        }}
      />
      {/* 巨型描邊字：裝飾 */}
      <span
        aria-hidden
        className="display-hero text-outline pointer-events-none absolute -bottom-6 left-[-4%] select-none opacity-40"
      >
        MSW
      </span>

      <div className="container-msw pub-pad relative">
        <div className="grid gap-6 md:gap-12 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <h2 className="mt-4 text-4xl font-black leading-[0.95] tracking-[-0.03em] sm:text-5xl lg:text-7xl">
              {isLoggedIn ? content.cta.title_member : content.cta.title_guest}
            </h2>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-white/70">
              {isLoggedIn ? content.cta.desc_member : content.cta.desc_guest}
            </p>
          </div>

          <div className="flex flex-col items-start gap-3 lg:col-span-4 lg:gap-4 lg:pt-16">
            {isLoggedIn ? (
              <>
                <Link
                  href="/run"
                  className="btn-base btn-vital btn-slab pub-press"
                  data-fx-sheen
                  data-fx-magnet
                >
                  {content.cta.primary_member} <ArrowRight size={18} />
                </Link>
                <Link
                  href="/training"
                  className="btn-base btn-ghost btn-slab"
                  data-fx-sheen
                  data-fx-magnet
                >
                  {content.cta.secondary_member}
                </Link>
              </>
            ) : (
              <>
                <Link
                  href="/signup"
                  className="btn-base btn-vital btn-slab pub-press"
                  data-fx-sheen
                  data-fx-magnet
                >
                  {content.cta.primary_guest} <ArrowRight size={18} />
                </Link>
                <Link
                  href="/login"
                  className="btn-base btn-ghost btn-slab"
                  data-fx-sheen
                  data-fx-magnet
                >
                  {content.cta.secondary_guest}
                </Link>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );

  /* 2026-11：programs（兩大核心活動）與 disciplines（各類訓練項目）已整段下架，
     所以對照表只剩 6 個區塊；型別用 HomeBlockId 子集，BlockId 本身不動。 */
  const sections: Record<HomeBlockId, ReactNode> = {
    hero: heroSection,
    stats: statsSection,
    about: aboutSection,
    reasons: reasonsSection,
    ranking: rankingSection,
    cta: ctaSection,
  };

  return (
    <>
      {/* ===== 首頁動效：純 client 掛載點，唔改變任何既有版面與文案 ===== */}
      <ScrollProgress />
      <RevealHome />
      <MarqueeBoost />
      <HoverFx />
      <BackToTop />

      {/* T-20：依 site_blocks 的 visible 過濾、依 HOME_SECTION_ORDER（站主指定）
          排序渲染。2026-11 起 programs／disciplines 已下架，DB 若仍把它們設為
          visible，會被 isHomeBlockId 過濾掉（不會渲染成空白區塊，也不會壞排序）。
          首頁輪播已移到 hero 區塊內、主標題之前（見 heroSection），
          所以這裡不再跟在 hero 之後插入輪播。

          「本月場次」不是 site_blocks 的一個區塊（DB 的 BlockId 沒有這個 id，
          加進去就要改資料庫），所以固定插在統計帶之後（scheduleAfterId）；
          若統計帶被後台隱藏，就改插在第一個區塊之後，確保它不會整塊消失。 */}
      {orderedBlocks.map((b) => (
        <Fragment key={b.id}>
          {sections[b.id]}
          {b.id === scheduleAfterId ? scheduleSection : null}
        </Fragment>
      ))}
    </>
  );
}
