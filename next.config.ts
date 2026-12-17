import type { NextConfig } from "next";

/*
 * ISSUE-61：CSP 的白名單來源。改 Supabase 專案時只改這三行。
 * storage host 之所以獨立寫，是因為 Storage 走同一個 host 的路徑，
 * 但保留變數方便日後若改用自訂 Storage 網域。
 */
const SUPABASE_HOST = "yaacbsdltqfdzwmawzes.supabase.co";
const SUPABASE_STORAGE_HOST = SUPABASE_HOST;

const nextConfig: NextConfig = {
  // H1：禁止 Server Actions。WAF 會攔截帶 next-action header 的 POST，
  // 所有寫入一律 Route Handler + 前端 fetch。
  // （原本這裡的 experimental.serverActions.bodySizeLimit 已刪除，
  //   圖片改由瀏覽器直傳 Supabase Storage，不再經過 Vercel Function。）
  images: {
    remotePatterns: [
      // Supabase Storage 產生的圖片網址
      //
      // 【安全修復 2026-11-13】原本是 hostname: "**.supabase.co"，
      // 等於放行「全世界任何人的 Supabase 專案」——任何人免費開一個專案、
      // 上傳 .svg，就能透過 /_next/image 讓本站的圖片優化器去抓他的內容
      // （SSRF 放大面 + 內容來源不可控）。實測攻擊路徑：
      //   /_next/image?url=https://audit-test-xyz123.supabase.co/x.svg
      //   修復前回 502/DNS_NOT_FOUND（代表「已放行，只是對方域名不存在」），
      //   修復後必須回 400（被白名單擋下）。
      //
      // 因此改為「只放行本專案」：hostname 精確匹配，不用任何萬用字元。
      // pathname 一併限制在公開物件路徑，避免順便放行簽名 URL / 其他 API。
      //   · site-assets      → 公開讀取，路徑 /storage/v1/object/public/site-assets/**
      //   · run-screenshots  → 私有桶，前端一律用 signed URL 且走 <img>
      //                        （不經 next/image），故不需在此放行。
      // ⚠️ 若日後更換 Supabase 專案（ref 改變），此處必須同步更新，
      //    否則遠端圖會 400。這是有意的取捨：精確白名單優先於方便。
      {
        protocol: "https",
        hostname: SUPABASE_HOST,
        pathname: "/storage/v1/object/public/**",
      },
    ],
  },

  // 去掉 X-Powered-By: Next.js（減少指紋洩漏）
  poweredByHeader: false,

  /**
   * 永久轉址（2026-11「關於我們整併」）
   *
   * `/about` 的內容已整併到 `/coaches` 底部的「關於我們」區塊
   * （`BrandIntro` 自帶 `id="about"`，`/coaches#about` 可定位）。
   *
   * 為什麼要寫在這裡、而不是只靠 `src/app/about/page.tsx` 的 permanentRedirect：
   * 本站有 `src/app/loading.tsx`，root 佈局的 HTML 外殼會先串流出去，頁面層的
   * redirect 只能在串流開始後以 RSC 指令做「客戶端跳轉」——實測 `GET /about`
   * 回的是 **200 OK 而不是 3xx**，搜尋引擎會把它當成真頁面收錄（等於轉址失效）。
   * `next.config` 的 redirects 在路由層、渲染之前生效，才會回真正的 308。
   *
   * `src/app/about/page.tsx` 的 permanentRedirect 保留為第二層保險：
   * 日後若有人移除這段設定，路由仍然是轉址而不是 404。
   */
  async redirects() {
    return [
      /**
       * 舊 Vercel 域名 → 新正式域名（2026-11-23 換域名）
       *
       * 為什麼要寫在這裡：`msw-street-workout.vercel.app` 是專案的永久別名，
       * 換了自訂域名之後它**仍然可以開**，於是同一份內容有兩個網址 → 搜尋引擎
       * 會把它當重複內容、舊連結與書籤也繼續落在舊域名（會員在那邊登入後
       * cookie 不共通，會看起來像「登入失效」）。在路由層回 308 一次解決：
       * 權重集中到新域名、舊連結自動帶到新站。
       *
       * 只匹配「正式別名」這一個 host，不影響任何 preview deployment
       * （`mswsupabase-git-xxx-….vercel.app` 之類），也不影響 www 自己。
       */
      {
        source: "/:path*",
        has: [{ type: "host" as const, value: "msw-street-workout.vercel.app" }],
        destination: "https://www.mswmacau.com/:path*",
        permanent: true, // 308
      },
      {
        source: "/about",
        destination: "/coaches#about",
        permanent: true, // 308
      },
      /**
       * 收費與會籍下架（2026-11-28 站主決定）
       *
       * `/pricing` 不再提供，一律 308 回首頁。與 `/about` 同理：寫在路由層
       * 才會回真正的 3xx（頁面層的 permanentRedirect 在有 `loading.tsx`
       * 的串流外殼下會變客戶端跳轉、回 200）。`src/app/pricing/page.tsx`
       * 保留為第二層保險。
       */
      {
        source: "/pricing",
        destination: "/",
        permanent: true, // 308
      },
      /**
       * ISSUE-04（2026-12-03）：`/challenge` 一直是 404。
       * /run 就是挑戰賽頁（Challenge 入口），用 308 導過去；
       * 寫在路由層才會回真正的 3xx（頁面層 redirect 在串流外殼下會變 200）。
       */
      {
        source: "/challenge",
        destination: "/run",
        permanent: true, // 308
      },
      /**
       * ISSUE-37：舊路徑 `/register` 一直 404（早期文案與外部連結用過）。
       * 註冊頁現在是 `/signup`，用 308 把舊連結接住。
       */
      {
        source: "/register",
        destination: "/signup",
        permanent: true, // 308
      },
    ];
  },

  // 安全標頭（2026-09-25 真機審計修復）
  // 注意：script-src / style-src 必須保留 'unsafe-inline'——
  // Next.js App Router 會在 HTML 內嵌 flight data <script>，
  // 而 Tailwind 與 <html style={cssVars}> 依賴內聯樣式；收緊會直接整爛個站。
  // 重點收緊的是 connect-src / img-src / object-src / frame-ancestors。
  async headers() {
    // 【2026-11-13 補】React 開發模式（dev）會用 eval() 做 hot reload / stack 還原，
    // 在沒有 'unsafe-eval' 的 CSP 下，每個頁面都會噴一則 console error：
    //   "eval() is not supported in this environment..."
    // 這是既有缺陷（與本次升級無關），但會令 dev 的 console 一直有紅字，
    // 蓋掉真正要看的錯誤。因此只在「非 production」時附加 'unsafe-eval'。
    // ⚠️ production 的 CSP 與原本逐字相同，沒有放寬任何東西。
    const isDev = process.env.NODE_ENV !== "production";
    const csp = [
      "default-src 'self'",
      /*
       * 'wasm-unsafe-eval'（2026-12-01，OCR 自動辨識）：
       * tesseract.js 在瀏覽器內以 WebAssembly 執行辨識；沒有這一項，
       * Chrome 會直接以 CSP 擋掉 WebAssembly 編譯（不是 JS eval，不放寬 JS）。
       */
      `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
      /*
       * worker-src：tesseract 以 Worker 執行（預設用 blob: 包 worker.min.js）。
       * 只放行同源與 blob:，不放行任何外部來源。
       */
      "worker-src 'self' blob:",
      "style-src 'self' 'unsafe-inline'",
      /*
       * data:/blob: 供截圖預覽（URL.createObjectURL）與內聯圖示。
       * ISSUE-61：原本寫 https://*.supabase.co——任何 Supabase 專案的圖片都放行，
       * 等於讓別的專案（甚至攻擊者自己的專案）可以充當本站圖片來源。
       * 收緊成「本專案 host + 本專案 Storage 網域」。
       */
      `img-src 'self' data: blob: https://${SUPABASE_HOST} https://${SUPABASE_STORAGE_HOST}`,
      "font-src 'self' data:",
      // ISSUE-61 & B-01：REST / Auth / Realtime 與 Storage 直傳只限本專案；
      // 補上 data: 供自架 Tesseract WASM 內部 fetch base64 payload，消除 console CSP 報錯
      `connect-src 'self' data: https://${SUPABASE_HOST} wss://${SUPABASE_HOST} https://${SUPABASE_STORAGE_HOST}`,
      /*
       * frame-src（2026-12-17，HYROX 相片回顧嵌入拍立享相簿）：
       * 詳情頁 /hyrox/[id] 用 <iframe> 嵌入當日攝影師的拍立享相簿
       * （https://live.pailixiang.com/album/...）。沒這條會落回 default-src
       * 'self'，瀏覽器直接以 CSP 擋掉 iframe。只放行這一個來源，不用萬用字元。
       */
      "frame-src https://live.pailixiang.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ");

    const securityHeaders = [
      { key: "Content-Security-Policy", value: csp },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=()",
      },
      // HSTS：強制瀏覽器後續一律走 HTTPS（max-age=63072000 = 2 年）。
      // 刻意【不加 preload】：
      //   1. 撤銷週期不對等——一旦進了瀏覽器內建的 HSTS preload list，
      //      移除申請到各瀏覽器版本生效是以「月」計，期間無法降級，
      //      但加上的成本只有一次部署，風險與收益不成比例。
      //   2. includeSubDomains 會連帶把舊子域一併鎖死，本站仍有部分
      //      歷史子域未完成 HTTPS 整備，貿然 preload 可能直接讓它們連不上。
      //   先用 max-age 讓真實流量自行記住，觀察穩定後再另行評估 preload。
      {
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains",
      },
    ];

    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};

export default nextConfig;
