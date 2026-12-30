/** MSW 街健館 — 站點與商業規則設定（全部集中在這裡，改數值不用動頁面） */

export const BRAND = {
  name: "MSW 街健館",
  nameEn: "Macau Street Workout",
  tagline: "用自身的重量，練出澳門最強的街頭力量",
  description:
    "MSW 街健館是澳門街頭健身社群平台。每週定期訓練、每月 300 公里跑步挑戰、積分與優惠券獎勵，讓訓練變成看得見的累積。",
  location: "澳門",
  email: "mswmacau2026@gmail.com",
  instagram: "@msw_street_workout",
  instagramUrl: "https://www.instagram.com/msw_street_workout",
  /**
   * 站主提供的品牌介紹，順序即為頁尾宣言的排版順序。
   * 唯讀陣列：任何頁面都只能讀取，不能在執行期被 push / splice 改動。
   */
  intro: [
    "首間以街頭健身為主題的訓練俱樂部",
    "HYROX 官方認證訓練場館",
    "Street Workout ｜ Calisthenics ｜ 斯巴達 ｜ HYROX",
    "以積極正面態度面對所有困難",
  ] as readonly string[],
} as const;

/**
 * 合作攝影師設定（方案一：僅於賽事相片回顧與攝影服務說明處低調署名，不干擾主流程）。
 * 集中管理單一來源：日後對方若更換正式網域，只需修改 url 一行。
 */
export const PHOTOGRAPHY_PARTNER = {
  name: "ATS Macau",
  subtitle: "澳門運動攝影",
  url: "https://atsmacau.manus.space",
  cta: "瀏覽完整運動作品集",
} as const;

/**
 * 首頁「關於我們／About」區塊文案（站主提供，用字不可改動）。
 * lead：定位宣言（大字主敘述）／philosophy：訓練理念／cta：號召。
 * 三段皆以完整段落存放，強調詞由頁面另行指定（不在這裡切段），
 * 避免為了排版而動到任何一個字。
 */
export const ABOUT = {
  eyebrow: "About / 關於我們",
  lead: "我們是澳門首間以街頭健身（Street Workout）為主題的訓練俱樂部，同時亦是 HYROX官方認證訓練場館。",
  philosophy:
    "我們相信，健身不只是提升體能，更是一種生活態度。透過科學化訓練系統、功能性體能訓練、HYROX專項課程及街頭健身訓練，我們致力協助每一位會員挑戰自身極限，發掘更好的自己。",
  cta: "無論你是健身新手、運動愛好者，還是準備挑戰 HYROX 賽事的運動員，我們都能為你提供專業指導及完善的訓練環境。",
} as const;

/** 積分與獎勵規則（預設方案） */
export const RULES = {
  /** 訓練簽到一次 */
  CHECKIN_POINTS: 10,
  /** 每 1 公里（後台確認後） */
  POINTS_PER_KM: 1,
  /** 月度達標額外獎勵 */
  MONTHLY_BONUS_POINTS: 200,
  /** 月度目標公里數 */
  MONTHLY_GOAL_KM: 300,
  /** 單次提交上限（防誤填，與 DB check 約束一致） */
  MAX_KM_PER_SUBMISSION: 200,
  /**
   * 週期規則的預設星期（後台「新增規則」表單的預設值，不是對外文案）。
   *
   * 這裡刻意**沒有**「預設訓練時間」常數：實際班表是多時段（週一 06:30／19:00／
   * 19:30、週二 20:00、週四 19:00／20:00／21:10、週六 19:00），
   * 任何硬編碼的單一時間都會跟班表打架。對外文案一律寫「時間見班表」；
   * 要顯示事實性時間就讀 getNextSession() 與 training_sessions 的 start_time。
   */
  TRAINING_WEEKDAY: 1, // 星期一
  /**
   * 使用者在瀏覽器選的「原檔」上限（僅前端提示用，檔案不會經過伺服器）。
   * 改名自 MAX_UPLOAD_MB（8）：改走瀏覽器直傳後不再受 Vercel 4.5MB 限制。
   */
  MAX_UPLOAD_SOURCE_MB: 12,
  /** canvas 壓縮後的目標上限（1.2MB），壓縮流程的重試基準 */
  MAX_UPLOAD_BYTES: 1_200_000,
  ALLOWED_IMAGE_TYPES: ["image/png", "image/jpeg", "image/webp"],
} as const;

/** 訓練項目（首頁「各類訓練」區塊，對應 run2gather 的活動分類網格） */
export const DISCIPLINES = [
  {
    title: "街頭健身",
    sub: "Street Workout",
    desc: "引體上升、雙槓屈臂撐、人體旗幟，以自身重量為負荷的全身訓練。",
    icon: "💪",
  },
  {
    title: "引體上升",
    sub: "Pull Up",
    desc: "背闊肌與握力的基礎，從懸垂、離心到爆發式引體的漸進課表。",
    icon: "🏋️",
  },
  {
    title: "雙槓屈臂撐",
    sub: "Dips",
    desc: "胸、三頭與核心的複合動作，建立上半身推力與肩部穩定度。",
    icon: "🤸",
  },
  {
    title: "核心訓練",
    sub: "Core",
    desc: "前側鏈與後側鏈核心，撐體、舉腿到龍旗的階段式訓練。",
    icon: "🧘",
  },
  {
    title: "長跑耐力",
    sub: "Running",
    desc: "每月 300 公里累積挑戰，上傳紀錄、後台確認、達標領優惠券。",
    icon: "🏃",
  },
  {
    title: "體能檢測",
    sub: "Conditioning",
    desc: "定期體能測驗，追蹤你的力量、耐力與爆發力變化曲線。",
    icon: "📈",
  },
] as const;

export const NAV_LINKS = [
  /**
   * 「主頁」：站主反映手機選單缺少回首頁的入口（原本只能點左上角 Logo）。
   * 同時套用到桌面導覽列與手機選單，兩邊共用同一份來源。
   * 若要改成「首頁」，只需改這一處 label。
   */
  { href: "/", label: "主頁" },
  { href: "/events", label: "活動" },
  { href: "/training", label: "定期訓練" },
  { href: "/run", label: "月度跑步挑戰" },
  { href: "/leaderboard", label: "排行榜" },
  /**
   * 「教練團隊」：新增導覽項（對應教練介紹頁 /coaches）。
   * ⚠️ 這是新增的顯示文案，請站主確認用詞。
   * 另外：頁面內容由後台 /admin/coaches 填入，尚未填寫時該頁是空的；
   *      若不想在資料備妥前就顯示這個入口，把這一行刪掉即可。
   */
  { href: "/coaches", label: "教練團隊" },
] as const;
