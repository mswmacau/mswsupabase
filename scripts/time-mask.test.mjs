/**
 * 成績時間／時分遮罩與相關表單規則的直測（Node 24 原生 type stripping，不需另裝套件）。
 * 執行：node scripts/time-mask.test.mjs
 *
 * 覆蓋 2026-12-13 第三方驗證要求：
 *   · parseClockMask／maskClockInput
 *   · 全形冒號貼上（1：15：30 → 75:30）
 *   · 前後空白 trim 後接受
 *   · 4:2 這類歧義貼上要報錯，不准靜默變 0:42
 *   · 跨日活動不比較時鐘（timesNeedOrderCheck）
 *   · 禮品整數欄亂填（parseStrictInteger）
 *   · 海外電話 7–15 位（normalizePhoneIntl）
 *
 * 2026-12-13 第二輪（第三方 P0 回歸）補：
 *   · 逐鍵模擬輸入：每個字元餵一次，逐步斷言中途值與最終值
 *     （1111／630／45、1930／0930／930）——上一輪就是漏了這個才出事
 *   · 退格逐步刪：11:11、6:30、19:30 每一步都要放行且真的變短
 *   · 貼上 4:2／19:3 仍然報錯；第 7 位數字才報「太長」
 *   · formatAgeGroupInput("35 - 39")、parseStrictInteger("e"／"1.5")
 */
import assert from "node:assert/strict";
import {
  applyClockMaskEdit,
  applyTimeMaskEdit,
  formatTimeMask,
  maskClockInput,
  maskTimeInput,
  parseClockMask,
  parseTimeMask,
  timeMaskToClock,
} from "../src/lib/time-input-mask.ts";
import { formatAgeGroupInput } from "../src/lib/hyrox-age-group.ts";
import { parseStrictInteger, timesNeedOrderCheck } from "../src/lib/admin-form-validation.ts";
import { normalizePhoneIntl } from "../src/lib/profile-fields.ts";

/**
 * 逐鍵模擬：把字串逐個字元餵進元件用的入口（每步都把上一步的值當 previousValue），
 * 這正是真實輸入框 onChange 的呼叫方式。任何一步回 invalid 就等於「卡死」。
 */
function typeTime(text, expectedSteps) {
  let value = "";
  const steps = [];
  for (const ch of text) {
    const raw = value + ch; // 游標在尾端再打一個字元
    const result = applyTimeMaskEdit(raw, 6, value);
    assert.equal(
      result.state,
      "ok",
      `逐鍵「${text}」打到「${raw}」被拒：${result.error ?? ""}`
    );
    value = result.value;
    steps.push(value);
  }
  assert.deepEqual(steps, expectedSteps, `逐鍵「${text}」的中途顯示`);
  console.log(`  · 逐鍵時間 ${text}：${steps.join(" → ")}`);
  return value;
}

function typeClock(text, expectedSteps) {
  let value = "";
  const steps = [];
  for (const ch of text) {
    const raw = value + ch;
    const result = applyClockMaskEdit(raw, value);
    assert.equal(
      result.state,
      "ok",
      `逐鍵「${text}」打到「${raw}」被拒：${result.error ?? ""}`
    );
    value = result.value;
    steps.push(value);
  }
  assert.deepEqual(steps, expectedSteps, `逐鍵「${text}」的中途顯示`);
  console.log(`  · 逐鍵時分 ${text}：${steps.join(" → ")}`);
  return value;
}

/** 退格：每次刪掉最後一個字元，必須每一步都放行、而且值真的變短 */
function backspaceAll(start, apply) {
  let value = start;
  const steps = [value];
  while (value !== "") {
    const next = value.slice(0, -1);
    const result = apply(next, value);
    assert.equal(
      result.state,
      "ok",
      `退格「${start}」刪到「${next}」被拒：${result.error ?? ""}`
    );
    assert.equal(result.value, next, `退格「${start}」刪到「${next}」時值被改寫`);
    value = result.value;
    steps.push(value);
  }
  console.log(`  · 退格 ${start}：${steps.map((s) => s || "空").join(" → ")}`);
  return steps;
}


/* 1. 空值：合法（empty），UI 不應報錯 */
assert.equal(maskTimeInput(""), "");
assert.equal(maskTimeInput("   "), "");
assert.deepEqual(parseTimeMask(""), { state: "empty" });
assert.deepEqual(parseTimeMask("   "), { state: "empty" });

/* 2. 1111 → 11:11（遮罩與解析一致） */
assert.equal(maskTimeInput("1111"), "11:11");
assert.deepEqual(parseTimeMask("11:11"), { state: "ok", seconds: 671 });
assert.equal(formatTimeMask(671), "11:11");

/* 3. 1199 → 遮罩成 11:99，秒數 99 超界 → 報錯 */
const over = parseTimeMask(maskTimeInput("1199"));
assert.equal(over.state, "invalid");
assert.match(over.error, /00–59/);
assert.equal(parseTimeMask("1199").state, "invalid");

/* 4. 字母 → 報錯 */
const abc = parseTimeMask("abc");
assert.equal(abc.state, "invalid");
assert.match(abc.error, /只可輸入數字/);

/* 5. 其他既有規則不回歸 */
assert.equal(maskTimeInput("630"), "6:30");
assert.equal(maskTimeInput("45"), "0:45");
assert.equal(maskTimeInput("0"), "");
assert.equal(parseTimeMask("75:30").seconds, 4530);
assert.equal(timeMaskToClock(4530), "01:15:30");
assert.equal(parseTimeMask("4:2").state, "invalid");
assert.equal(parseTimeMask("1234567").state, "invalid");

/* 6. 全形冒號的舊 h:mm:ss 貼上 → 分:秒（1：15：30 → 75:30） */
assert.deepEqual(applyTimeMaskEdit("1：15：30"), { state: "ok", value: "75:30" });
assert.deepEqual(applyTimeMaskEdit("1:15:30"), { state: "ok", value: "75:30" });

/* 7. 前後空白 trim 後接受 */
assert.deepEqual(applyTimeMaskEdit("  11:11  "), { state: "ok", value: "11:11" });
assert.deepEqual(applyTimeMaskEdit("  1111  "), { state: "ok", value: "11:11" });
assert.deepEqual(applyClockMaskEdit("  9：30  "), { state: "ok", value: "9:30" });

/* 8. 4:2 這類歧義貼上要報錯，不准靜默變成 0:42 */
const ambiguous = applyTimeMaskEdit("4:2", 6, "");
assert.equal(ambiguous.state, "invalid");
assert.match(ambiguous.error, /分:秒/);
// 但使用者退格（變短）要放行，否則刪不掉
assert.deepEqual(applyTimeMaskEdit("11:1", 6, "11:11"), {
  state: "ok",
  value: "11:1",
});

/* 9. parseClockMask／maskClockInput */
assert.equal(maskClockInput("1930"), "19:30");
assert.equal(maskClockInput("930"), "9:30");
assert.deepEqual(parseClockMask("19:30"), { state: "ok", value: "19:30" });
assert.deepEqual(parseClockMask("9"), { state: "ok", value: "09:00" });
assert.deepEqual(parseClockMask("19:30:00"), { state: "ok", value: "19:30" });
assert.equal(parseClockMask("2400").state, "invalid");
assert.equal(parseClockMask("1960").state, "invalid");
assert.equal(parseClockMask("abc").state, "invalid");
assert.equal(applyClockMaskEdit("19:3", "").state, "invalid");
assert.equal(applyClockMaskEdit("12345").state, "invalid");

/* 10. 跨日活動不比較時鐘；同日或未填結束日期才比較 */
assert.equal(timesNeedOrderCheck("2026-12-20", "2026-12-21"), false);
assert.equal(timesNeedOrderCheck("2026-12-20", "2026-12-20"), true);
assert.equal(timesNeedOrderCheck("2026-12-20", ""), true);

/* 11. 禮品四欄嚴格整數（type=text 後真的收到原始字串） */
assert.equal(parseStrictInteger("500"), 500);
assert.equal(parseStrictInteger("-3"), -3);
assert.equal(parseStrictInteger(" 42 "), 42);
assert.equal(parseStrictInteger(""), null);
assert.ok(Number.isNaN(parseStrictInteger("1e3")));
assert.ok(Number.isNaN(parseStrictInteger("1.5")));
assert.ok(Number.isNaN(parseStrictInteger("abc")));

/* 12. 會員電話：7–15 位數字，港澳／內地／海外都收 */
assert.equal(normalizePhoneIntl("66123456"), "66123456");
assert.equal(normalizePhoneIntl("+853 6612 3456"), "66123456");
assert.equal(normalizePhoneIntl("+86 138 0013 8000"), "8613800138000");
assert.equal(normalizePhoneIntl("(02) 2345-6789"), "0223456789");
assert.equal(normalizePhoneIntl("123456"), null);
assert.equal(normalizePhoneIntl("1234567890123456"), null);
assert.equal(normalizePhoneIntl("abcdefg"), null);

/* 13. 逐鍵輸入成績時間（P0 回歸）：每個中途值都要出現，任何一步都不得報錯 */
assert.equal(typeTime("1111", ["0:01", "0:11", "1:11", "11:11"]), "11:11");
assert.equal(parseTimeMask("11:11").seconds, 671);

const typed630 = typeTime("630", ["0:06", "6:3", "6:30"]);
assert.equal(typed630, "6:30");
assert.equal(parseTimeMask(typed630).seconds, 390);

const typed45 = typeTime("45", ["0:04", "0:45"]);
assert.equal(typed45, "0:45");
assert.equal(parseTimeMask(typed45).seconds, 45);

/* 14. 逐鍵輸入時:分（P0 回歸）：1930／0930，中途不得跳出 1:93 這種不可能的分鐘 */
assert.equal(typeClock("1930", ["1", "19", "19:3", "19:30"]), "19:30");
assert.deepEqual(parseClockMask("19:30"), { state: "ok", value: "19:30" });
assert.equal(typeClock("0930", ["0", "09", "09:3", "09:30"]), "09:30");
assert.deepEqual(parseClockMask("09:30"), { state: "ok", value: "09:30" });
assert.equal(typeClock("930", ["9", "93", "9:30"]), "9:30");

/* 15. 退格刪字：每一步都要放行、值真的變短，不准被遮罩彈回 */
assert.deepEqual(backspaceAll("11:11", (raw, prev) => applyTimeMaskEdit(raw, 6, prev)), [
  "11:11",
  "11:1",
  "11:",
  "11",
  "1",
  "",
]);
assert.deepEqual(backspaceAll("6:30", (raw, prev) => applyTimeMaskEdit(raw, 6, prev)), [
  "6:30",
  "6:3",
  "6:",
  "6",
  "",
]);
assert.deepEqual(backspaceAll("19:30", (raw, prev) => applyClockMaskEdit(raw, prev)), [
  "19:30",
  "19:3",
  "19:",
  "19",
  "1",
  "",
]);

/* 16. 貼上整段歧義字串仍然報錯（逐鍵放行 ≠ 貼上放行），而且不准靜默改寫 */
assert.equal(applyTimeMaskEdit("4:2", 6, "").state, "invalid");
assert.equal(applyTimeMaskEdit("4:2", 6, "0:04").state, "invalid");
assert.equal(applyClockMaskEdit("19:3", "").state, "invalid");
assert.equal(applyClockMaskEdit("19:3", "9:30").state, "invalid");
// 完整形狀的貼上照收（純數字、HH:MM、舊 h:mm:ss）
assert.deepEqual(applyClockMaskEdit("0930", ""), { state: "ok", value: "09:30" });
assert.deepEqual(applyTimeMaskEdit("75:30", 6, ""), { state: "ok", value: "75:30" });

/* 17. 逐鍵打滿 6 位為止都放行，第 7 位才報「太長」 */
assert.equal(
  typeTime("456789", ["0:04", "0:45", "4:56", "45:67", "456:78", "4567:89"]),
  "4567:89"
);
const tooLong = applyTimeMaskEdit("4567:891", 6, "4567:89");
assert.equal(tooLong.state, "invalid");
assert.match(tooLong.error, /最多 6 位/);

/* 18. 年齡組別：35 - 39（帶空白）要收斂成 35-39 */
assert.equal(formatAgeGroupInput("35 - 39"), "35-39");
assert.equal(formatAgeGroupInput("3539"), "35-39");

/* 19. 禮品整數欄：e、1.5 一律 NaN（type=text 後真的會收到這些字串） */
assert.ok(Number.isNaN(parseStrictInteger("e")));
assert.ok(Number.isNaN(parseStrictInteger("1.5")));

console.log(
  "PASS 空→合法 ／ 1111→11:11 ／ 1199→報錯 ／ abc→報錯 ／ 全形1：15：30→75:30 ／ " +
    "空白trim ／ 4:2→報錯 ／ parseClockMask ／ maskClockInput ／ 跨日不比較 ／ " +
    "禮品整數 ／ 海外電話 ／ 逐鍵1111、630、45 ／ 逐鍵1930、0930、930 ／ " +
    "退格11:11、6:30、19:30 ／ 貼上4:2、19:3→報錯 ／ 第7位→太長 ／ 年齡組別35 - 39 ／ e、1.5→NaN"
);
