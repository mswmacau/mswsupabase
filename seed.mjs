// 建立示範會員帳號（選用）。
// 用法：
//   SUPABASE_URL=<專案 URL> SUPABASE_SERVICE_KEY=<service_role key> \
//   SEED_DEMO_PASSWORD=<至少 8 碼的示範密碼> node seed.mjs
// 預設只建立示範用的 runner 帳號；管理員帳號請改由 schema.sql 末尾的 SQL 指定（見 DEPLOYMENT.md）。
//
// 【安全（ISSUE-03）】
//   · 密碼不再寫死在檔案裡：沒設 SEED_DEMO_PASSWORD 就直接中止。
//     寫死的密碼會隨 repo 一起散布，任何人都能拿去登入有跑過 seed 的站台。
//   · 正式專案（URL 含正式 ref）預設禁止執行；真的要在正式庫建示範帳號，
//     必須明確設 ALLOW_SEED_ON_PROD=true，避免手滑把 demo 帳號灌進正式環境。
import { createClient } from "@supabase/supabase-js";

const URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;

if (!URL || !SERVICE_KEY) {
  console.error("請先設定環境變數 SUPABASE_URL 與 SUPABASE_SERVICE_KEY。");
  process.exit(1);
}

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD;
if (!DEMO_PASSWORD) {
  console.error(
    "缺少 SEED_DEMO_PASSWORD。\n" +
      "請以環境變數提供示範帳號密碼（至少 8 碼），例如：\n" +
      "  SEED_DEMO_PASSWORD='你的密碼' node seed.mjs\n" +
      "（密碼刻意不寫在檔案裡：寫死會隨 repo 散布。）"
  );
  process.exit(1);
}
if (DEMO_PASSWORD.length < 8) {
  console.error("SEED_DEMO_PASSWORD 至少 8 個字元（Supabase 密碼政策）。");
  process.exit(1);
}

/** 正式專案的 project ref；用來阻止「在正式庫跑 seed」。 */
const PROD_REF = "yaacbsdltqfdzwmawzes";
if (URL.includes(PROD_REF) && process.env.ALLOW_SEED_ON_PROD !== "true") {
  console.error(
    `偵測到正式專案（${PROD_REF}），已中止。\n` +
      "若確實要在正式庫建立示範帳號，請明確加上 ALLOW_SEED_ON_PROD=true 再執行。"
  );
  process.exit(1);
}

const supabase = createClient(URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// 示範帳號：密碼一律取自 SEED_DEMO_PASSWORD（不再寫死）。
const USERS = [
  { email: "runner1@msw.test", password: DEMO_PASSWORD, name: "阿健" },
  { email: "runner2@msw.test", password: DEMO_PASSWORD, name: "小玲" },
  { email: "runner3@msw.test", password: DEMO_PASSWORD, name: "阿明" },
];

async function main() {
  for (const u of USERS) {
    const { data, error } = await supabase.auth.admin.createUser({
      email: u.email,
      password: u.password,
      email_confirm: true,
      user_metadata: { display_name: u.name },
    });

    if (error) {
      if (/already/i.test(error.message)) {
        console.log("EXISTS:", u.email);
      } else {
        console.log("ERROR:", u.email, error.message);
        continue;
      }
    } else {
      console.log("CREATED:", u.email, data.user.id);
    }

    // 查出 id 以便設 role
    const { data: list } = await supabase.auth.admin.listUsers({ page: 1, perPage: 100 });
    const found = list?.users?.find((x) => x.email === u.email);
    if (!found) continue;

    if (u.admin) {
      const { error: upErr } = await supabase
        .from("profiles")
        .update({ role: "admin", display_name: u.name })
        .eq("id", found.id);
      console.log("  -> admin role:", upErr ? upErr.message : "OK");
    }
  }

  const { data: profs } = await supabase
    .from("profiles")
    .select("id, display_name, role, points, total_km");
  console.log("PROFILES:", JSON.stringify(profs, null, 2));
}

main();
