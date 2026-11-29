"use client";

/**
 * src/app/admin/slides/SlidesManager.tsx — 首頁輪播的後台管理（client）
 *
 * 端點（與 src/app/api/admin/slides/route.ts 的契約對齊）：
 *   GET  /api/admin/slides → { ok:true, slides:HomeSlide[] }
 *   POST { action:'create', path, alt } | { action:'update', id, alt?, link_url?, is_active? }
 *        | { action:'remove', id } | { action:'reorder', ids }
 *
 * 上傳流程（多張）：逐張「裁剪（ImageCropDialog）→ uploadSlideImage ×2 → POST create」。
 *   需求 2 起，每張圖先裁成 16:9（桌面）＋4:3（手機）兩個尺寸，
 *   手機版路徑以 path_mobile_path 一併送出；按「取消」＝放棄這批剩下的圖。
 *   一張失敗不影響其他張，最後統一回報「成功 N 張、失敗 M 張」，不會把失敗當成成功。
 *
 * 【為什麼不用 @/lib/upload 的 uploadImageFile】
 * 那個函式的 UploadKind 只有 event / logo / hero / coach / reward / run / payment
 * （src/lib/upload.ts:22-33），沒有 "home"，buildPath（同檔 61-83）也不會產生
 * home/ 前綴；但 migration-home-slides.sql 的 home_slides_path_fmt 約束要求
 * path 必須以 home/ 開頭。本次交付範圍不含 upload.ts，所以在本檔自建一個
 * 只做「壓縮 → 直傳 site-assets 的 home/ 前綴」的小函式，
 * 壓縮（compressImage）與錯誤文案沿用同一套。
 * 待辦：若日後允許改 upload.ts，應把 "home" 併回 UploadKind 並刪掉這裡的重複。
 *
 * 邊界（三項都必須有）：載入中（3 秒後補文字）、空清單（文案）、失敗（可重讀／重試）。
 *
 * 【手機列式版型（<768px）】
 * 改動前手機與桌面共用同一份 grid 卡片：每張 = 16:9 預覽圖（390px 寬下約 201px
 * 高）+ 兩個輸入框 + 一整排 44px 操作鈕，四張就把頁面撐到 9.2 屏。手機的主因
 * 不是資料多，而是「每張卡都把表單攤開」。
 * 現在手機改成每張一列（48×48 縮圖 + 標題 + 序號 + 狀態），點一下才展開編輯面板，
 * 收合狀態每列約 62px。桌面完全維持原本的 grid 卡片（≥768px 才顯示）。
 *
 * 【高度預算（390×844 實測後回推）】
 * 整頁 2,500px 的目標扣掉全站外殼（header 65 + footer 757 + section 上下留白）
 * 約 1,000px，內容區只剩 1,481px；再扣頁首說明 103、張數卡 110、上傳鈕 104
 * 與三個 20px 間距，列表只剩約 1,080px → 16 張 × 58 + 15 × 4 = 988px。
 * 這就是縮圖取 48×48 而不是 64×64 的原因：16 張時 64px 縮圖單是列表就要
 * 1,280px，目標在數學上不可能達成。48×48 在手機上仍足以辨識是哪一張圖，
 * 點開後面板裡也有完整 alt 文字可確認。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { pickImagePair, publicAssetUrl } from "@/lib/assets";
import { createClient } from "@/lib/supabase/client";
import { compressImage, extFromMime, ImgError } from "@/lib/image-compress";
import { FetchError, requestJson } from "@/lib/fetch-json";
import type { HomeSlide } from "@/lib/home-slides";
import {
  ImageCropDialog,
  type CropOutput,
} from "@/components/admin/ImageCropDialog";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ImagePlus,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";

/** 硬上限，與 migration-home-slides.sql 的 trigger 一致（不要在 client import 伺服器模組的常數） */
const MAX_SLIDES = 30;
/** 一次最多選幾張，避免一次拉太久 */
const MAX_FILES_PER_BATCH = 20;
const SLIDE_BUCKET = "site-assets";

/* =============================================================
 * 上傳：壓縮 → 直傳 site-assets/home/
 * ============================================================= */
async function uploadSlideImage(file: File): Promise<string> {
  const supabase = createClient();
  if (!supabase) throw new ImgError("尚未連接 Supabase，請稍後再試。");

  const blob = await compressImage(file);
  const ext = extFromMime(blob.type || "image/jpeg");
  const path = `home/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const { error } = await supabase.storage
    .from(SLIDE_BUCKET)
    .upload(path, blob, {
      upsert: false,
      cacheControl: "31536000",
      contentType: blob.type || "image/jpeg",
    });

  if (error) {
    const msg = (error.message ?? "").toLowerCase();
    if (/row-level security|permission|not authorized/i.test(msg)) {
      throw new ImgError("沒有上傳權限，請重新登入後再試。");
    }
    throw new ImgError("圖片上傳失敗，請稍後再試。");
  }

  return path;
}

/** 把檔名去掉副檔名，當作 alt 的預設值（使用者一定要能改） */
function altFromFile(file: File): string {
  const base = file.name.replace(/\.[^.]+$/, "").trim();
  // alt 上限 120 字（DB 約束），這裡先截短避免第一次 create 就被擋
  return base.slice(0, 120) || "首頁形象圖";
}

/** 錯誤 → 可直接顯示的中文句子（有欄位級錯誤就取第一個） */
function errorMessage(err: unknown): string {
  if (err instanceof FetchError) {
    const firstField = err.fields ? Object.values(err.fields)[0] : undefined;
    return firstField ?? err.message;
  }
  if (err instanceof Error) return err.message;
  return "操作失敗，請稍後再試。";
}

/**
 * 手機版圖片路徑。
 *
 * 後端（src/app/api/admin/slides/route.ts）已於 2026-11-28 改名為
 * `path_mobile_path`（對齊「<同欄位>_mobile_path」規則，圖片欄位是 `path`）。
 * 舊的過渡寫法 `?? withNew.mobile_path` 已移除：HomeSlide 不再有那個欄位。
 */
function slideMobilePath(slide: HomeSlide): string | null {
  const value = slide.path_mobile_path ?? null;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * 後台 create 帶的手機版欄位名。與後端契約一致（白客 2026-11-28 確認）：
 * 字串＝設定、null／空字串＝清空、不帶＝不動這一欄。
 * 注意：後端回應的 `mobile_saved:false` 代表「沒帶」或「DB 還沒有這一欄」，
 * **不是失敗**——DB 欄位要站主手貼 migration 才會存在，所以這裡不把它當錯誤處理
 * （本輪文案凍結，也不能新增「手機版尚未啟用」之類的提示）。
 */
const MOBILE_PATH_KEY = "path_mobile_path" as const;

/**
 * 輪播位置（需求 5）：`home` 首頁、`hyrox` HYROX 頁。
 *
 * 預設值必須是 `home`——migration 尚未加 placement 欄位時，
 * 後端會忽略這個參數並回全部列，行為與改動前逐字相同。
 */
export type SlidePlacement = "home" | "hyrox";

/* =============================================================
 * 元件
 * ============================================================= */
export function SlidesManager({ initialSlides }: { initialSlides: HomeSlide[] }) {
  const [slides, setSlides] = useState<HomeSlide[]>(initialSlides);
  /** 目前正在編輯哪一種位置的輪播（首頁／HYROX 頁） */
  const [placement, setPlacement] = useState<SlidePlacement>("home");
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [uploading, setUploading] = useState<{ total: number; done: number } | null>(
    null
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reordering, setReordering] = useState(false);

  // 手機列式清單：哪幾張是展開的（各自獨立，允許同時展開多張）。
  // 桌面卡片是「全部欄位攤開」，不需要這個狀態。
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});

  // 每列的 alt / link_url 草稿（以 id 為 key）
  const [drafts, setDrafts] = useState<
    Record<string, { alt: string; link_url: string }>
  >(() =>
    Object.fromEntries(
      initialSlides.map((s) => [
        s.id,
        { alt: s.alt, link_url: s.link_url ?? "" },
      ])
    )
  );

  const fileRef = useRef<HTMLInputElement>(null);
  const aliveRef = useRef(true);

  /* ---------------- 需求 2：逐張裁剪（共用中心＋縮放，一次輸出兩尺寸） ----------------
   * 這一頁本來就是「多選一次上傳」，所以裁剪做成**逐張排隊**：
   *   選 5 張 → 第 1 張跳出裁剪彈窗 → 完成裁剪 → 上傳這兩張 → 第 2 張…
   * 用 Promise 把彈窗的確認／取消接回 for-await 迴圈，避免另寫一套狀態機。
   * 按「取消」＝放棄這批剩下的圖（已完成的照樣計入成功數）。
   */
  const [cropFile, setCropFile] = useState<{ id: number; file: File } | null>(null);
  const cropIdRef = useRef(0);
  const cropResolveRef = useRef<((result: CropOutput | null) => void) | null>(null);

  const cropOne = useCallback((file: File) => {
    return new Promise<CropOutput | null>((resolve) => {
      cropResolveRef.current = resolve;
      cropIdRef.current += 1;
      setCropFile({ id: cropIdRef.current, file });
    });
  }, []);

  const finishCrop = useCallback((result: CropOutput | null) => {
    const resolve = cropResolveRef.current;
    cropResolveRef.current = null;
    setCropFile(null);
    resolve?.(result);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      // 卸載時把還掛著的等待結束掉，否則 for-await 會永遠停在這裡
      cropResolveRef.current?.(null);
      cropResolveRef.current = null;
    };
  }, []);

  /** 以伺服器清單為準（同時帶回 sort_order 與 created_at 的真相） */
  const applyList = useCallback((list: HomeSlide[]) => {
    setSlides(list);
    setDrafts(
      Object.fromEntries(
        list.map((s) => [s.id, { alt: s.alt, link_url: s.link_url ?? "" }])
      )
    );
  }, []);

  /** 手動／操作後重讀（會顯示 loading） */
  const load = useCallback(async () => {
    setLoading(true);
    setSlow(false);
    setError(null);
    try {
      const data = await requestJson<{ slides?: HomeSlide[] }>(
        `/api/admin/slides?placement=${placement}`,
        { method: "GET" }
      );
      if (!aliveRef.current) return;
      applyList(data.slides ?? []);
    } catch (err) {
      if (!aliveRef.current) return;
      // 這裡最常見的原因是 migration 還沒跑（API 回 SCHEMA_OUTDATED），
      // 所以一定要把後端訊息原樣顯示，不能靜默成空清單。
      setError(errorMessage(err));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [applyList, placement]);

  // 掛載後對帳一次：表面上是多打一次 API，實際上是把「表還沒建」這類
  // 伺服器端才知道的問題顯示給管理員（initialSlides 只會是空陣列）。
  // 注意：所有 setState 都放在 promise 回呼裡，effect body 本身不碰 state。
  useEffect(() => {
    requestJson<{ slides?: HomeSlide[] }>(
      `/api/admin/slides?placement=${placement}`,
      { method: "GET" }
    )
      .then((data) => {
        if (aliveRef.current) applyList(data.slides ?? []);
      })
      .catch((err: unknown) => {
        if (aliveRef.current) setError(errorMessage(err));
      })
      .finally(() => {
        if (aliveRef.current) setLoading(false);
      });
  }, [applyList, placement]);

  // 超過 3 秒給文字說明，而不是只有轉圈
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, [loading]);

  /* ---------------- 多選上傳 ---------------- */
  async function handleFiles(fileList: FileList) {
    const room = MAX_SLIDES - slides.length;
    if (room <= 0) {
      setError(`已經有 ${MAX_SLIDES} 張，請先刪除不需要的圖片再加新的。`);
      return;
    }

    const picked = Array.from(fileList);
    const files = picked.slice(0, Math.min(MAX_FILES_PER_BATCH, room));

    if (picked.length > files.length) {
      setNotice(
        `這次只處理 ${files.length} 張${
          picked.length > MAX_FILES_PER_BATCH
            ? `（一次最多 ${MAX_FILES_PER_BATCH} 張）`
            : `（上限 ${MAX_SLIDES} 張）`
        }，其餘請再選一次。`
      );
    }

    setError(null);
    setUploading({ total: files.length, done: 0 });

    const failed: string[] = [];
    let added = 0;

    for (const [i, file] of files.entries()) {
      // 先裁剪（16:9 桌面 ＋ 4:3 手機）；按取消＝放棄這批剩下的圖
      const cropped = await cropOne(file);
      if (!cropped) break;

      try {
        const path = await uploadSlideImage(cropped.desktop);
        const mobilePath = cropped.mobile
          ? await uploadSlideImage(cropped.mobile)
          : null;
        await requestJson<{ slide?: HomeSlide }>("/api/admin/slides", {
          method: "POST",
          body: {
            action: "create",
            path,
            [MOBILE_PATH_KEY]: mobilePath,
            alt: altFromFile(file),
            placement,
          },
        });
        added += 1;
      } catch (err) {
        failed.push(`${file.name}：${errorMessage(err)}`);
      }
      if (aliveRef.current) setUploading({ total: files.length, done: i + 1 });
    }

    if (fileRef.current) fileRef.current.value = "";
    if (!aliveRef.current) return;

    setUploading(null);
    if (added > 0) {
      setNotice(
        `已上傳 ${added} 張輪播圖${failed.length > 0 ? `，${failed.length} 張失敗` : ""}。請補齊替代文字。`
      );
      await load();
    }
    if (failed.length > 0) {
      setError(`有 ${failed.length} 張未成功：${failed.join("；")}`);
    }
  }

  /* ---------------- 逐列操作 ---------------- */
  async function patchSlide(id: string, body: Record<string, unknown>) {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      const data = await requestJson<{ slide?: HomeSlide; message?: string }>(
        "/api/admin/slides",
        { method: "POST", body: { action: "update", id, ...body } }
      );
      if (!aliveRef.current) return;
      const slide = data.slide;
      if (slide) {
        setSlides((prev) => prev.map((s) => (s.id === id ? slide : s)));
        setDrafts((prev) => ({
          ...prev,
          [id]: { alt: slide.alt, link_url: slide.link_url ?? "" },
        }));
      }
      setNotice(data.message ?? "已更新。");
    } catch (err) {
      if (aliveRef.current) setError(errorMessage(err));
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  }

  async function toggleActive(slide: HomeSlide) {
    await patchSlide(slide.id, { is_active: !slide.is_active });
  }

  async function saveDraft(slide: HomeSlide) {
    const draft = drafts[slide.id];
    if (!draft) return;
    await patchSlide(slide.id, {
      alt: draft.alt,
      link_url: draft.link_url.trim() === "" ? null : draft.link_url.trim(),
    });
  }

  async function removeSlide(slide: HomeSlide) {
    const ok = window.confirm(
      `確定刪除這張輪播圖？\n（圖片檔會一併從儲存空間移除）`
    );
    if (!ok) return;

    setBusyId(slide.id);
    setError(null);
    setNotice(null);
    try {
      const data = await requestJson<{ message?: string }>("/api/admin/slides", {
        method: "POST",
        body: { action: "remove", id: slide.id },
      });
      if (!aliveRef.current) return;
      setSlides((prev) => prev.filter((s) => s.id !== slide.id));
      setNotice(data.message ?? "已刪除輪播圖。");
      await load();
    } catch (err) {
      if (aliveRef.current) setError(errorMessage(err));
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  }

  /** 上下移：先樂觀更新畫面，失敗回滾並提示 */
  async function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= slides.length) return;

    const previous = slides;
    const next = [...slides];
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;

    setSlides(next);
    setReordering(true);
    setError(null);
    setNotice(null);
    try {
      await requestJson<Record<string, never>>("/api/admin/slides", {
        method: "POST",
        body: { action: "reorder", ids: next.map((s) => s.id) },
      });
      if (!aliveRef.current) return;
      setNotice("已更新輪播順序。");
      await load();
    } catch (err) {
      if (!aliveRef.current) return;
      setSlides(previous);
      setError(errorMessage(err));
    } finally {
      if (aliveRef.current) setReordering(false);
    }
  }

  /**
   * 切換「首頁／HYROX 頁」。
   * 清空清單再讓上面的 effect 依新的 placement 重讀，避免短暫把首頁的圖
   * 顯示在 HYROX 分頁下（那會讓管理員以為 HYROX 已經有圖）。
   */
  function switchPlacement(next: SlidePlacement) {
    if (next === placement) return;
    setPlacement(next);
    setSlides([]);
    setDrafts({});
    setError(null);
    setNotice(null);
    setLoading(true);
  }

  const full = slides.length >= MAX_SLIDES;
  const busy = uploading !== null || reordering || cropFile !== null;

  return (
    <div className="min-w-0 space-y-5">
      {/* ===== 位置切換（需求 5）：首頁／HYROX 頁 ===== */}
      <div
        role="group"
        aria-label="輪播位置"
        className="flex flex-wrap items-center gap-2"
      >
        {(
          [
            { key: "home", label: "首頁" },
            { key: "hyrox", label: "HYROX 頁" },
          ] as const
        ).map((opt) => {
          const active = placement === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              aria-pressed={active}
              onClick={() => switchPlacement(opt.key)}
              className={`btn-base min-h-11 px-4 text-xs ${active ? "btn-vital" : "btn-ghost"}`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* ===== 數量與規格 ===== */}
      <div className="card-dark min-w-0 p-3 md:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-semibold text-white/85">
            目前 {slides.length} / {MAX_SLIDES} 張
          </p>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || busy}
            className="btn-base btn-ghost min-h-11 px-3 py-2 text-xs disabled:opacity-60"
          >
            {loading ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <RefreshCw size={14} />
            )}
            重新整理
          </button>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-white/60">
          建議 10–20 張，1600×900（16:9），單張壓縮後 &lt;300KB。整批上傳時系統會自動壓縮；
          iPhone 相片請先轉 JPG，或在相機設定改為「相容性最佳」。
        </p>
      </div>

      {/* ===== 上傳 ===== */}
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="hidden"
        disabled={busy || full}
        onChange={(e) => {
          const files = e.target.files;
          if (files && files.length > 0) void handleFiles(files);
        }}
      />

      <button
        type="button"
        disabled={busy || full}
        onClick={() => fileRef.current?.click()}
        className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-white/25 bg-black/20 px-4 py-5 text-center transition hover:border-cobalt-bright hover:bg-black/40 disabled:opacity-50 md:py-6"
      >
        {uploading ? (
          <>
            <Loader2 size={24} className="animate-spin text-white/75" />
            <span className="text-sm font-semibold text-white/75">
              上傳中… {uploading.done} / {uploading.total}
            </span>
          </>
        ) : (
          <>
            <ImagePlus size={24} className="text-white/70" />
            <span className="text-sm font-semibold text-white/75">
              {full ? "已達上限，請先刪除不需要的圖片" : "點擊選擇圖片（可多選）"}
            </span>
            <span className="text-[11px] text-white/45">
              一次最多 {MAX_FILES_PER_BATCH} 張，jpg／png／webp
            </span>
          </>
        )}
      </button>

      {/* ===== 提示（不可靜默） ===== */}
      {error && (
        <div
          role="alert"
          className="min-w-0 rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-red-200"
        >
          <span className="break-words">{error}</span>
        </div>
      )}
      {notice && (
        <p
          role="status"
          aria-live="polite"
          className="flex items-start gap-1.5 text-xs text-emerald-300"
        >
          <CheckCircle2 size={14} className="mt-0.5 flex-none" />
          <span className="min-w-0 break-words">{notice}</span>
        </p>
      )}

      {/* ===== 載入中 ===== */}
      {loading && slides.length === 0 && (
        <div role="status" className="px-1 py-4 text-center">
          <Loader2 size={18} className="mx-auto animate-spin text-white/50" />
          <p className="mt-2 text-xs text-white/55">正在讀取輪播圖…</p>
          {slow && (
            <p className="mt-1 text-[11px] text-white/45">
              比平常慢，可以按「重新整理」再試。
            </p>
          )}
        </div>
      )}

      {/* ===== 空狀態 ===== */}
      {!loading && slides.length === 0 && !error && placement === "home" && (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-5 text-center text-xs leading-relaxed text-white/60">
          還沒有輪播圖。上傳 10–20 張首頁形象圖，就會自動顯示在首頁主視覺下方。
        </p>
      )}

      {/* ===== 清單 =====
          手機（<768px）與桌面（≥768px）是兩份 DOM，但**共用同一組 handler 與 state**
          （move / toggleActive / saveDraft / removeSlide、drafts、busyId 都只有一份）。
          刻意不抽成「同一個元件＋參數」：手機是收合列、桌面是攤平的表單卡，
          兩邊的 markup 幾乎沒有交集，硬抽反而讓桌面版型被捲進改動風險。
          這裡重複的只有 JSX 呈現，寫入邏輯沒有第二套。 */}

      {/* --- 手機：每張投影片一列（縮圖 64×64 + 標題 + 狀態），點開才展開編輯 --- */}
      {slides.length > 0 && (
        <ul className="min-w-0 space-y-1 md:hidden">
          {slides.map((slide, index) => {
            // 手機列（<768px）＝手機版優先；沒有手機版就回退桌面版，不會破圖
            const pair = pickImagePair(slide.path, slideMobilePath(slide));
            const url = publicAssetUrl(pair.mobileSrc ?? pair.src);
            const draft = drafts[slide.id] ?? {
              alt: slide.alt,
              link_url: slide.link_url ?? "",
            };
            const rowBusy = busyId === slide.id;
            const disabled = busy || rowBusy;
            const dirty =
              draft.alt !== slide.alt ||
              draft.link_url !== (slide.link_url ?? "");
            const expanded = openIds[slide.id] === true;
            const panelId = `slide-panel-${slide.id}`;

            return (
              <li
                key={slide.id}
                className="min-w-0 overflow-hidden rounded-xl border border-ink-line bg-black/25"
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={panelId}
                  onClick={() =>
                    setOpenIds((prev) => ({
                      ...prev,
                      [slide.id]: !prev[slide.id],
                    }))
                  }
                  className="flex w-full items-center gap-2.5 px-2.5 py-1 text-left transition hover:bg-white/5"
                >
                  {/* 縮圖：在按鈕內屬裝飾，用 alt=""（按鈕本身已有文字標籤，
                      再念一次 alt 對讀屏是重複噪音）。
                      48×48 而非 64×64：見檔頭「高度預算」——16 張時 64px 縮圖
                      光列表就要 1,280px，扣掉外殼與頁首後數學上到不了 2,500px。 */}
                  <span className="relative block h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-black/40">
                    {url ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={url}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full items-center justify-center px-1 text-center text-[9px] leading-tight text-white/40">
                        無圖
                      </span>
                    )}
                    <span className="absolute left-0 top-0 rounded-br-md bg-black/75 px-1 text-[10px] font-semibold leading-4 text-white/85">
                      {index + 1}
                    </span>
                  </span>

                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-white/85">
                      {draft.alt.trim() === "" ? "（未填替代文字）" : draft.alt}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5">
                      <span className="text-[11px] leading-4 text-white/55">
                        第 {index + 1} 張
                      </span>
                      <span
                        className={`rounded border px-1 text-[10px] font-semibold leading-4 ${
                          slide.is_active
                            ? "border-emerald-500/50 text-emerald-300"
                            : "border-amber-500/50 text-amber-300"
                        }`}
                      >
                        {slide.is_active ? "啟用中" : "已停用"}
                      </span>
                      {dirty && (
                        <span className="text-[10px] leading-4 text-white/45">
                          未儲存
                        </span>
                      )}
                    </span>
                  </span>

                  <ChevronDown
                    size={16}
                    aria-hidden
                    className={`shrink-0 text-white/45 transition-transform ${
                      expanded ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {expanded && (
                  <div
                    id={panelId}
                    className="min-w-0 space-y-2.5 border-t border-ink-line p-3"
                  >
                    <label className="block min-w-0">
                      <span className="mb-1 block text-[11px] font-semibold text-white/60">
                        替代文字（必填）
                      </span>
                      <input
                        value={draft.alt}
                        maxLength={120}
                        disabled={disabled}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [slide.id]: { ...draft, alt: e.target.value },
                          }))
                        }
                        placeholder="例如：會員在館內進行街頭健身訓練"
                        className="field min-w-0 px-2.5 py-1.5 text-xs"
                      />
                    </label>

                    <label className="block min-w-0">
                      <span className="mb-1 block text-[11px] font-semibold text-white/60">
                        連結（選填，只接受 / 開頭）
                      </span>
                      <input
                        value={draft.link_url}
                        maxLength={300}
                        disabled={disabled}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [slide.id]: { ...draft, link_url: e.target.value },
                          }))
                        }
                        placeholder="/events"
                        className="field min-w-0 px-2.5 py-1.5 text-xs"
                      />
                    </label>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={disabled || index === 0}
                        onClick={() => void move(index, -1)}
                        aria-label={`把第 ${index + 1} 張往上移`}
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/25 text-white/80 transition hover:border-white/60 disabled:opacity-35"
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        disabled={disabled || index === slides.length - 1}
                        onClick={() => void move(index, 1)}
                        aria-label={`把第 ${index + 1} 張往下移`}
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/25 text-white/80 transition hover:border-white/60 disabled:opacity-35"
                      >
                        <ArrowDown size={15} />
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={slide.is_active}
                        aria-label={`第 ${index + 1} 張是否啟用`}
                        disabled={disabled}
                        onClick={() => void toggleActive(slide)}
                        className={`inline-flex min-h-11 items-center rounded-lg border px-2.5 text-[11px] font-semibold transition disabled:opacity-45 ${
                          slide.is_active
                            ? "border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/15"
                            : "border-white/25 text-white/60 hover:bg-white/5"
                        }`}
                      >
                        {slide.is_active ? "啟用中" : "已停用"}
                      </button>

                      <button
                        type="button"
                        disabled={disabled || !dirty}
                        onClick={() => void saveDraft(slide)}
                        className="btn-base btn-ghost min-h-11 px-2.5 py-1.5 text-[11px] disabled:opacity-45"
                      >
                        {rowBusy ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <>
                            <Save size={13} /> 儲存
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => void removeSlide(slide)}
                        aria-label={`刪除第 ${index + 1} 張輪播圖`}
                        className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-red-500/45 text-red-300 transition hover:bg-red-500/15 disabled:opacity-45"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* --- 桌面（≥768px）：原本的 grid 卡片，markup 與改動前一致 --- */}
      {slides.length > 0 && (
        <ul className="hidden min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid xl:grid-cols-3">
          {slides.map((slide, index) => {
            // 桌面卡片（≥768px）固定 16:9 框，用桌面版最準；
            // 手機版路徑不假設存在（pickImagePair 會把空白正規化成 null）
            const pair = pickImagePair(slide.path, slideMobilePath(slide));
            const url = publicAssetUrl(pair.src);
            const draft = drafts[slide.id] ?? {
              alt: slide.alt,
              link_url: slide.link_url ?? "",
            };
            const rowBusy = busyId === slide.id;
            const disabled = busy || rowBusy;
            const dirty =
              draft.alt !== slide.alt ||
              draft.link_url !== (slide.link_url ?? "");

            return (
              <li
                key={slide.id}
                className="min-w-0 overflow-hidden rounded-xl border border-ink-line bg-black/25"
              >
                <div className="relative aspect-[16/9] w-full overflow-hidden bg-black/40">
                  {url ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={url}
                      alt={slide.alt}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex h-full items-center justify-center text-[11px] text-white/40">
                      預覽不可用（圖片網址未設定）
                    </span>
                  )}
                  <span className="absolute left-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-white/85">
                    {index + 1}
                  </span>
                  {!slide.is_active && (
                    <span className="absolute right-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300">
                      已停用
                    </span>
                  )}
                </div>

                <div className="min-w-0 space-y-2.5 p-3">
                  <label className="block min-w-0">
                    <span className="mb-1 block text-[11px] font-semibold text-white/60">
                      替代文字（必填）
                    </span>
                    <input
                      value={draft.alt}
                      maxLength={120}
                      disabled={disabled}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [slide.id]: { ...draft, alt: e.target.value },
                        }))
                      }
                      placeholder="例如：會員在館內進行街頭健身訓練"
                      className="field min-w-0 px-2.5 py-1.5 text-xs"
                    />
                  </label>

                  <label className="block min-w-0">
                    <span className="mb-1 block text-[11px] font-semibold text-white/60">
                      連結（選填，只接受 / 開頭）
                    </span>
                    <input
                      value={draft.link_url}
                      maxLength={300}
                      disabled={disabled}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [slide.id]: { ...draft, link_url: e.target.value },
                        }))
                      }
                      placeholder="/events"
                      className="field min-w-0 px-2.5 py-1.5 text-xs"
                    />
                  </label>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={disabled || index === 0}
                      onClick={() => void move(index, -1)}
                      aria-label={`把第 ${index + 1} 張往上移`}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/25 text-white/80 transition hover:border-white/60 disabled:opacity-35"
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || index === slides.length - 1}
                      onClick={() => void move(index, 1)}
                      aria-label={`把第 ${index + 1} 張往下移`}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/25 text-white/80 transition hover:border-white/60 disabled:opacity-35"
                    >
                      <ArrowDown size={15} />
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={slide.is_active}
                      aria-label={`第 ${index + 1} 張是否啟用`}
                      disabled={disabled}
                      onClick={() => void toggleActive(slide)}
                      className={`inline-flex min-h-11 items-center rounded-lg border px-2.5 text-[11px] font-semibold transition disabled:opacity-45 ${
                        slide.is_active
                          ? "border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/15"
                          : "border-white/25 text-white/60 hover:bg-white/5"
                      }`}
                    >
                      {slide.is_active ? "啟用中" : "已停用"}
                    </button>

                    <button
                      type="button"
                      disabled={disabled || !dirty}
                      onClick={() => void saveDraft(slide)}
                      className="btn-base btn-ghost min-h-11 px-2.5 py-1.5 text-[11px] disabled:opacity-45"
                    >
                      {rowBusy ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <>
                          <Save size={13} /> 儲存
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => void removeSlide(slide)}
                      aria-label={`刪除第 ${index + 1} 張輪播圖`}
                      className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-red-500/45 text-red-300 transition hover:bg-red-500/15 disabled:opacity-45"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* ===== 裁剪彈窗（逐張；一次裁出 16:9 桌面 ＋ 4:3 手機） ===== */}
      {cropFile && (
        <ImageCropDialog
          // id 每張圖都不同：換圖就換實例，objectURL／縮放／中心點全部重來
          key={cropFile.id}
          file={cropFile.file}
          mode="dual"
          onCancel={() => finishCrop(null)}
          onConfirm={(result) => finishCrop(result)}
        />
      )}
    </div>
  );
}
