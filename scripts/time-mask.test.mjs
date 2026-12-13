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
import { readFileSync } from "node:fs";
import {
  DURATION_MAX_SECONDS,
  applyClockMaskEdit,
  applyDurationMaskEdit,
  applyTimeMaskEdit,
  editTimeInput,
  formatDurationHMS,
  formatTimeMask,
  isIncompleteMaskedValue,
  maskClockInput,
  maskDurationInput,
  maskTimeInput,
  parseClockMask,
  parseTimeMask,
  timeLimitLabel,
  timeMaskToClock,
  clockToDurationInput,
  clockToTimeMask,
  formatDurationInputValue,
} from "../src/lib/time-input-mask.ts";
import { formatAgeGroupInput } from "../src/lib/hyrox-age-group.ts";
import { parseStrictInteger, timesNeedOrderCheck } from "../src/lib/admin-form-validation.ts";
import { normalizePhoneIntl } from "../src/lib/profile-fields.ts";
import { parseStationTime, STATION_MAX_SECONDS } from "../src/lib/hyrox-stations.ts";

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

/* 3. 1199 → 遮罩不會顯示 11:99；分:秒欄逐鍵／貼上 1199 直接擋（秒 > 59） */
assert.equal(maskTimeInput("1199"), "119:9");
// 2026-12-14 第四輪：冇冒號的純數字一律當「形狀未完成」，唔再靜默當 11 分 99 秒
assert.equal(parseTimeMask("1199").state, "invalid");
assert.equal(parseTimeMask("11:99").seconds, 759); // 60 進位：11:99 → 12:39
assert.equal(applyTimeMaskEdit("1199", 6, "").state, "invalid");
assert.equal(applyTimeMaskEdit("1199", 6, "1:19").state, "invalid"); // 逐鍵第 4 位就要擋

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

/* 17. 逐鍵打滿 6 位為止都放行，第 7 位才報「太長」；
    而且中途永遠不會出現秒數 ≥ 60（舊版會顯示 45:67、756:0） */
assert.equal(
  typeTime("453012", ["0:04", "0:45", "4:53", "45:30", "453:01", "4530:12"]),
  "4530:12"
);
const tooLong = applyTimeMaskEdit("4530:121", 6, "4530:12");
assert.equal(tooLong.state, "invalid");
assert.match(tooLong.error, /最多 6 位/);

/* 17b. 分:秒 欄：4 位之後尾兩位一定係秒，>59 即報錯（唔會留 756:0） */
assert.equal(applyTimeMaskEdit("7560", 6, "7:56").state, "invalid");
assert.equal(applyTimeMaskEdit("7599", 6, "7:59").state, "invalid");
assert.deepEqual(applyTimeMaskEdit("7560", 6, "7:5"), {
  state: "invalid",
  error: "秒數必須介乎 00–59（例：17:05）。",
});

/* 18. 年齡組別：35 - 39（帶空白）要收斂成 35-39 */
assert.equal(formatAgeGroupInput("35 - 39"), "35-39");
assert.equal(formatAgeGroupInput("3539"), "35-39");

/* 19. 禮品整數欄：e、1.5 一律 NaN（type=text 後真的會收到這些字串） */
assert.ok(Number.isNaN(parseStrictInteger("e")));
assert.ok(Number.isNaN(parseStrictInteger("1.5")));

/* =============================================================
 * 20–27. 2026-12-14 店主要求：完賽時間兩種格式、60 進位、上限 24 小時、
 * 分:秒 欄秒數永不 ≥ 60、錯值不入框（截圖 170:70 事件）
 * ============================================================= */

/** 逐鍵模擬（完賽時間模式）：每步都不得被拒，且中途值不得出現 :60 以上 */
function typeDuration(text, expectedSteps) {
  let value = "";
  const steps = [];
  for (const ch of text) {
    const result = editTimeInput(value + ch, value, {
      allowHours: true,
      maxDigits: 6,
      maxSeconds: DURATION_MAX_SECONDS,
    });
    assert.equal(
      result.state,
      "ok",
      `逐鍵完賽時間「${text}」打到「${value + ch}」被拒：${result.error ?? ""}`
    );
    value = result.value;
    assert.doesNotMatch(value, /:(6\d|[7-9]\d)$/, `中途值「${value}」秒數 ≥ 60`);
    steps.push(value);
  }
  assert.deepEqual(steps, expectedSteps, `逐鍵完賽時間「${text}」的中途顯示`);
  console.log(`  · 逐鍵完賽時間 ${text}：${steps.join(" → ")}`);
  return value;
}

/** 模擬輸入框：被擋下的編輯保留上一個合法值（錯值不入框） */
function typeInto(start, raw, options) {
  const result = editTimeInput(raw, start, options);
  return result.state === "ok" ? result.value : start;
}

const FINISH_OPTS = { allowHours: true, maxDigits: 6, maxSeconds: DURATION_MAX_SECONDS };
const STATION_OPTS = { maxDigits: 6, maxSeconds: STATION_MAX_SECONDS };

/* 20. 逐鍵 7530 → 75:30（分:秒）；11530 → 1:15:30（時:分:秒） */
assert.equal(typeDuration("7530", ["0:07", "7:5", "7:53", "75:30"]), "75:30");
assert.equal(typeDuration("11530", ["0:01", "0:11", "1:15", "11:53", "1:15:30"]), "1:15:30");

/* 21. 貼上兩種格式都收，換算成同一個秒數（儲存一律存秒） */
assert.deepEqual(applyDurationMaskEdit("75:30"), { state: "ok", value: "75:30" });
assert.deepEqual(applyDurationMaskEdit("1:15:30"), { state: "ok", value: "1:15:30" });
assert.equal(parseTimeMask("75:30").seconds, 4530);
assert.equal(parseTimeMask("1:15:30").seconds, 4530);
assert.equal(timeMaskToClock(parseTimeMask("1:15:30").seconds), "01:15:30");
assert.equal(formatTimeMask(4530), "75:30");
assert.equal(formatDurationHMS(4530), "1:15:30");

/* 22. 60 進位：不准出現 :60（貼上） */
assert.deepEqual(applyDurationMaskEdit("1:60:00"), { state: "ok", value: "2:00:00" });
assert.deepEqual(applyDurationMaskEdit("75:60"), { state: "ok", value: "76:00" });
assert.deepEqual(applyDurationMaskEdit("170:70"), { state: "ok", value: "171:10" });
assert.equal(parseTimeMask("1:60:00").seconds, 7200);
assert.equal(parseTimeMask("75:60").seconds, 4560);

/* 23. 上限 24 小時：25:00:00、24:00:00（86400 秒）即時擋；23:59:59 收 */
assert.equal(applyDurationMaskEdit("25:00:00").state, "invalid");
assert.match(applyDurationMaskEdit("25:00:00").error, /24 小時/);
assert.equal(applyDurationMaskEdit("24:00:00").state, "invalid");
assert.equal(parseTimeMask("25:00:00").state, "invalid");
assert.equal(parseTimeMask("23:59:59").seconds, 86399);
assert.equal(DURATION_MAX_SECONDS, 86399);

/* 24. 分:秒 欄（8 站）：秒數 > 59 一律擋，170:70 不會留在框裡 */
assert.equal(typeInto("", "170:70", STATION_OPTS), "");
assert.equal(typeInto("4:21", "170:70", STATION_OPTS), "4:21");
assert.equal(applyTimeMaskEdit("170:70", 6, "").state, "invalid");
assert.match(applyTimeMaskEdit("170:70", 6, "").error, /00–59/);
assert.equal(parseStationTime("170:70").state, "invalid");

/* 25. 分:秒 欄超站點上限（40:00 = 2400 秒）即時擋；30:30 合法 */
assert.equal(typeInto("", "120:32", STATION_OPTS), "");
assert.match(editTimeInput("120:32", "", STATION_OPTS).error, /40:00/);
assert.equal(typeInto("", "30:30", STATION_OPTS), "30:30");
assert.equal(parseStationTime("30:30").seconds, 1830);
assert.equal(timeLimitLabel(2400), "40:00");
assert.equal(timeLimitLabel(DURATION_MAX_SECONDS), "23:59:59");

/* 26. 分:秒 欄逐鍵打 17070：中途不顯示 1:70，最後被上限擋住 */
let stationTyped = "";
const stationSteps = [];
for (const ch of "17070") {
  const result = editTimeInput(stationTyped + ch, stationTyped, STATION_OPTS);
  if (result.state !== "ok") break;
  stationTyped = result.value;
  stationSteps.push(stationTyped);
  assert.doesNotMatch(stationTyped, /:(6\d|[7-9]\d)$/, `中途值「${stationTyped}」秒數 ≥ 60`);
}
assert.equal(stationTyped, "17:07"); // 第 5 位（1707 分）超 40:00，被擋
console.log(`  · 逐鍵站點 17070：${stationSteps.join(" → ")}（1707 分被擋）`);

/* 27. 時:分（後台活動／場次）：2400、1960、25:00 即時擋，合法值照收 */
const typeClockInto = (start, raw) => {
  const result = applyClockMaskEdit(raw, start);
  return result.state === "ok" ? result.value : start;
};
assert.equal(applyClockMaskEdit("2400", "").state, "invalid");
assert.equal(applyClockMaskEdit("1960", "").state, "invalid");
assert.equal(applyClockMaskEdit("25:00", "").state, "invalid");
assert.deepEqual(applyClockMaskEdit("1930", ""), { state: "ok", value: "19:30" });
assert.equal(typeClockInto("", "2500"), ""); // 被擋 → 不會留 25:00
assert.equal(typeClockInto("19:30", "2400"), "19:30");

/* 28. 有上限的欄位退格仍然逐步放行（不准為了擋超限把退格一起卡死） */
function backspaceWithLimit(start, options) {
  let value = start;
  const steps = [value];
  while (value !== "") {
    const next = value.slice(0, -1);
    const result = editTimeInput(next, value, options);
    assert.equal(
      result.state,
      "ok",
      `退格「${start}」刪到「${next}」被拒：${result.error ?? ""}`
    );
    assert.equal(result.value, next, `退格「${start}」刪到「${next}」時值被改寫`);
    value = result.value;
    steps.push(value);
  }
  console.log(`  · 退格 ${start}（有上限）：${steps.map((s) => s || "空").join(" → ")}`);
}
backspaceWithLimit("40:00", STATION_OPTS);
backspaceWithLimit("1:15:30", FINISH_OPTS);

/* =============================================================
 * 29–37. 2026-12-14 第四輪（第三方重驗 P0／P1／P2）
 *   · 完賽時間 6 位逐鍵：101930／235959／105930 一個數字都不能被改寫
 *   · 7560 不再留「756:0」，定義成時:分:秒開頭（等第 5 位）
 *   · 5 位完整值再打第 6 位 → 報錯保留原值，不變 11:53:00
 *   · 退格後補秒數第一位只可 0–5
 *   · 退格成純兩位數 → 解析失敗（唔會靜默當秒數）
 *   · 上限／格式／排課輸入框：原始碼層面同一個數字、同一個元件
 * ============================================================= */

/* 29. 逐鍵 101930 → 10:19:30（舊版：第 5 鍵靜默進位成 1:02:33，最後變 10:23:30） */
const typed101930 = typeDuration(
  "101930",
  ["0:01", "0:10", "1:01", "10:19", "10:19:3", "10:19:30"]
);
assert.equal(typed101930, "10:19:30");
assert.notEqual(typed101930, "10:23:30");
assert.equal(parseTimeMask(typed101930).seconds, 10 * 3600 + 19 * 60 + 30);

/* 30. 逐鍵 235959 → 23:59:59（舊版：第 6 鍵被 24 小時上限擋死，打唔入） */
const typed235959 = typeDuration(
  "235959",
  ["0:02", "0:23", "2:35", "23:59", "23:59:5", "23:59:59"]
);
assert.equal(typed235959, "23:59:59");
assert.equal(parseTimeMask(typed235959).seconds, DURATION_MAX_SECONDS);

/* 31. 逐鍵 105930 → 10:59:30（舊版會變 11:03:30） */
const typed105930 = typeDuration(
  "105930",
  ["0:01", "0:10", "1:05", "10:59", "10:59:3", "10:59:30"]
);
assert.equal(typed105930, "10:59:30");
assert.equal(parseTimeMask(typed105930).seconds, 10 * 3600 + 59 * 60 + 30);

/* 32. 7560：定義成「時:分:秒」開頭（7:56:0），唔留 756:0、亦唔靜默進位成 76:00
       ——4 位一進位，1163（1:16:30 的第 4 鍵）會變 12:03，第 5 鍵永遠回不去 */
const typed7560 = typeDuration("7560", ["0:07", "7:5", "7:56", "7:56:0"]);
assert.equal(maskDurationInput("7560"), "7:56:0");
assert.notEqual(typed7560, "756:0");
assert.notEqual(typed7560, "76:00");
assert.equal(parseTimeMask(typed7560).state, "invalid"); // 半成品：失焦／送出要報錯
assert.match(parseTimeMask(typed7560).error, /秒數要兩位/);
console.log(`  · 7560 定義：${typed7560}（未完成，送出會報錯；不會變成 756:0）`);

/* 33. 1:16:30 逐鍵（舊版 4 位進位會把它變成 1:20:30） */
assert.equal(typeDuration("11630", ["0:01", "0:11", "1:16", "1:16:3", "1:16:30"]), "1:16:30");

/* 34. 2026-12-14 第五輪 P0：5 位完整值再打第 6 位照收（舊版封鎖令 42.9% 的
       6 位完賽時間在第 6 鍵卡死）。6 個數字如實讀成 HH:MM:SS，
       1:15:30 + 0 → 11:53:00，畫面同時顯示「＝ 11 小時 53 分 0 秒」換算。 */
assert.equal(typeInto("1:15:30", "1:15:300", FINISH_OPTS), "11:53:00");
assert.equal(parseTimeMask("11:53:00").seconds, 11 * 3600 + 53 * 60);
assert.equal(typeDuration("100000", ["0:01", "0:10", "1:00", "10:00", "1:00:00", "10:00:00"]), "10:00:00");
assert.equal(
  typeDuration("101530", ["0:01", "0:10", "1:01", "10:15", "1:01:53", "10:15:30"]),
  "10:15:30"
);
assert.equal(
  typeDuration("123456", ["0:01", "0:12", "1:23", "12:34", "1:23:45", "12:34:56"]),
  "12:34:56"
);

/* 35. P2：退格後補秒數第一位限 0–5（6:9 ＝ 6 分 90 秒，一定超界） */
assert.equal(typeInto("6:", "6:9", FINISH_OPTS), "6:");
assert.match(editTimeInput("6:9", "6:", FINISH_OPTS).error, /0–5/);
assert.equal(typeInto("6:", "6:4", FINISH_OPTS), "6:4");
assert.equal(typeInto("6:4", "6:45", FINISH_OPTS), "6:45");
assert.equal(typeInto("1:15:", "1:15:9", FINISH_OPTS), "1:15:");
assert.equal(typeInto("1:15:", "1:15:0", FINISH_OPTS), "1:15:0");
// 分:秒 欄（站點）一樣
assert.equal(typeInto("6:", "6:9", STATION_OPTS), "6:");
assert.equal(typeInto("6:", "6:4", STATION_OPTS), "6:4");
// 逐鍵時「秒數第一位打 6–9」同樣要擋（176 唔會變 17:6 秒）
assert.equal(applyTimeMaskEdit("176", 6, "17").state, "invalid");
assert.match(applyTimeMaskEdit("176", 6, "17").error, /0–5/);

/* 36. P2：退格成純兩位數（11）／只剩冒號（11:）／單一位秒（17:0）
       失焦或送出都解析失敗，唔會靜默當成 11 秒 */
assert.equal(parseTimeMask("11").state, "invalid");
assert.equal(parseTimeMask("1").state, "invalid");
assert.match(parseTimeMask("11").error, /格式不完整/);
assert.equal(parseTimeMask("11:").state, "invalid");
assert.match(parseTimeMask("11:").error, /請補秒數/);
assert.equal(parseTimeMask("17:0").state, "invalid");
assert.match(parseTimeMask("17:0").error, /秒數要兩位/);
// 但逐鍵唔會因此卡死：退格到 11 再打數字仍然可以繼續成形
assert.deepEqual(applyTimeMaskEdit("111", 6, "11"), { state: "ok", value: "1:11" });
// 真正的完整值照收
assert.equal(parseTimeMask("17:05").seconds, 1025);
assert.equal(parseTimeMask("1:15:30").seconds, 4530);

/* 37. P1：上限 86399（23:59:59）前後端同一個數字 */
assert.equal(DURATION_MAX_SECONDS, 86399);
assert.equal(parseTimeMask("23:59:59").seconds, 86399);
assert.equal(typeInto("", "23:59:59", FINISH_OPTS), "23:59:59");
assert.equal(typeInto("", "24:00:00", FINISH_OPTS), "");
assert.equal(typeInto("23:59:59", "23:59:60", FINISH_OPTS), "23:59:59");

/* 38. P1：原始碼層面——後台 API 上限＝86399、排課改用 ClockMaskInput、
       完賽數據 maxSeconds 統一 DURATION_MAX_SECONDS（唔再各自寫 86400） */
const readSource = (relative) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

const adminResultsRoute = readSource("../src/app/api/admin/hyrox/results/route.ts");
assert.ok(!/parsedSec\s*>\s*28800/.test(adminResultsRoute), "後台 API 仍有 28800 上限");
assert.ok(/parsedSec\s*>\s*86399/.test(adminResultsRoute), "後台 API 上限未對齊 86399");

for (const name of ["BatchGenerateDialog.tsx", "SessionFormDialog.tsx"]) {
  const src = readSource(`../src/app/admin/schedule/${name}`);
  assert.ok(!/type="time"/.test(src), `${name} 仍有原生 type="time"`);
  assert.ok(/ClockMaskInput/.test(src), `${name} 未改用 ClockMaskInput`);
}

for (const name of ["ResultSubmitForm.tsx", "ResultsReview.tsx"]) {
  const src = readSource(`../src/components/hyrox/${name}`);
  assert.ok(!/86400/.test(src), `${name} 仍有 86400（應統一 DURATION_MAX_SECONDS）`);
  assert.ok(/DURATION_MAX_SECONDS/.test(src), `${name} 未引用 DURATION_MAX_SECONDS`);
}

/* 39. P2：遮罩欄「冇冒號＝退格殘留」，8 站／跑步／完賽數據都唔可以當秒數 */
assert.equal(isIncompleteMaskedValue("42"), true);
assert.equal(isIncompleteMaskedValue(""), false);
assert.equal(isIncompleteMaskedValue("   "), false);
assert.equal(isIncompleteMaskedValue("4:21"), false);
assert.equal(isIncompleteMaskedValue("1:15:30"), false);
// 解析器本身照舊（OCR／舊值相容，純數字＝秒數），所以一定要在表單層先擋
assert.equal(parseStationTime("42").seconds, 42);
assert.equal(parseStationTime("42").state, "ok");

/* =============================================================
 * 40–45. 2026-12-14 第五輪（第二輪重驗 P0／P1／P2）
 * ============================================================= */

/* 40. P0-1：allowHours 欄的初始值 ≥ 3600 秒一律 H:MM:SS，
       退格改秒之後唔會被重新解讀成另一個時間（100:00 → 1:00:05 事件） */
assert.equal(formatDurationInputValue(6000), "1:40:00");
assert.equal(formatDurationInputValue(3600), "1:00:00");
assert.equal(formatDurationInputValue(3599), "59:59");
assert.equal(formatDurationInputValue(4530), "1:15:30");
assert.equal(clockToDurationInput("01:40:00"), "1:40:00");
assert.equal(clockToDurationInput("00:59:59"), "59:59");
assert.equal(clockToDurationInput("01:15:30"), "1:15:30");
assert.equal(clockToTimeMask("01:40:00"), "100:00"); // 舊寫法仍可用於純分:秒欄

// 既有 1:40:00 → 退格一格再補秒：1:40:05，不會變 1:00:05
const edited6000 = typeInto("1:40:00", "1:40:0", FINISH_OPTS);
assert.equal(edited6000, "1:40:0");
assert.equal(typeInto(edited6000, "1:40:05", FINISH_OPTS), "1:40:05");
assert.equal(parseTimeMask("1:40:05").seconds, 6005);
assert.notEqual(parseTimeMask("1:40:05").seconds, 3605); // 舊 bug：1:00:05

// 退格兩格（刪走整組秒）再重打 59：1:40:59
assert.equal(typeInto("1:40:00", "1:40:", FINISH_OPTS), "1:40:");
assert.equal(typeInto("1:40:", "1:40:5", FINISH_OPTS), "1:40:5");
assert.equal(typeInto("1:40:5", "1:40:59", FINISH_OPTS), "1:40:59");
assert.equal(parseTimeMask("1:40:59").seconds, 6059);

// 初始值唔會再寫成 100:00（6 個數字）
assert.notEqual(formatDurationInputValue(6000), "100:00");
assert.equal(formatDurationInputValue(6000).replace(/\D/g, "").length, 5);

/* 41. P0-1 原始碼層面：OCR 帶入與後台審核草稿都用同一個格式化函式 */
const submitSrc = readSource("../src/components/hyrox/ResultSubmitForm.tsx");
assert.ok(
  /setFinishInput\(formatDurationInputValue\(targetOcr\.finishSeconds\)\)/.test(submitSrc),
  "OCR 完賽時間未用 formatDurationInputValue"
);
const reviewSrc = readSource("../src/components/hyrox/ResultsReview.tsx");
assert.ok(
  /finish_time:\s*clockToDurationInput\(row\.finish_label\)/.test(reviewSrc),
  "後台審核草稿未用 clockToDurationInput"
);

/* 42. P0-2：全量掃描 00:00:00–13:59:59（50400 筆）逐鍵全過，
       每一鍵都不得被拒、中途秒數不得 ≥ 60、最終秒數必須等於原值 */
{
  const scanned = 50400;
  for (let s = 0; s < scanned; s += 1) {
    const code =
      String(Math.floor(s / 3600)).padStart(2, "0") +
      String(Math.floor((s % 3600) / 60)).padStart(2, "0") +
      String(s % 60).padStart(2, "0");
    let value = "";
    for (let i = 0; i < code.length; i += 1) {
      const raw = value + code[i];
      const result = editTimeInput(raw, value, FINISH_OPTS);
      assert.equal(
        result.state,
        "ok",
        `6 位完賽「${code}」第 ${i + 1} 鍵（${raw}）被拒：${result.error ?? ""}`
      );
      value = result.value;
      assert.doesNotMatch(value, /:(6\d|[7-9]\d)$/, `「${code}」中途值「${value}」秒數 ≥ 60`);
    }
    const parsed = parseTimeMask(value);
    if (s === 0) {
      // 全零＝清空（遮罩的既有規則），解析結果是 empty 不是 ok
      assert.equal(parsed.state, "empty", `6 位完賽「${code}」應視為清空`);
    } else {
      assert.equal(parsed.state, "ok", `6 位完賽「${code}」最終值「${value}」解析失敗`);
      assert.equal(parsed.seconds, s, `6 位完賽「${code}」最終值「${value}」秒數不符`);
    }
  }
  console.log(`  · 全量掃描 6 位完賽時間 ${scanned} 筆：逐鍵全過、最終秒數全部一致`);
}

/* 43. P1：extra_metrics 100:00–199:59（6000 筆）逐鍵全過（10600 唔再卡死） */
{
  const opts = { maxDigits: 6, maxSeconds: DURATION_MAX_SECONDS };
  let scanned = 0;
  for (let s = 6000; s <= 11999; s += 1) {
    const masked = formatTimeMask(s); // 100:00 … 199:59
    let value = "";
    for (const ch of masked.replace(/\D/g, "")) {
      const result = editTimeInput(value + ch, value, opts);
      assert.equal(
        result.state,
        "ok",
        `額外數據「${masked}」打到「${value + ch}」被拒：${result.error ?? ""}`
      );
      value = result.value;
      assert.doesNotMatch(value, /:(6\d|[7-9]\d)$/, `「${masked}」中途值「${value}」秒數 ≥ 60`);
    }
    assert.equal(value, masked, `額外數據「${masked}」最終顯示`);
    const parsed = parseTimeMask(value);
    assert.equal(parsed.state, "ok", `額外數據「${masked}」解析失敗`);
    assert.equal(parsed.seconds, s, `額外數據「${masked}」秒數不符`);
    scanned += 1;
  }
  assert.equal(scanned, 6000);
  console.log(`  · 全量掃描 extra_metrics 100:00–199:59 ${scanned} 筆：逐鍵全過`);
}
assert.equal(typeInto("", "10600", { maxDigits: 6, maxSeconds: DURATION_MAX_SECONDS }), "106:00");
assert.equal(parseTimeMask("106:00").seconds, 6360);
assert.equal(typeInto("", "19959", { maxDigits: 6, maxSeconds: DURATION_MAX_SECONDS }), "199:59");
assert.equal(parseTimeMask("199:59").seconds, 11999);
assert.equal(editTimeInput("1060", "", { maxDigits: 6, maxSeconds: DURATION_MAX_SECONDS }).state, "invalid"); // 貼上歧義值照樣要求完整形狀

/* 44. P2：時:分欄退格後補分鐘第一位只可 0–5（19: + 7 即時擋） */
assert.equal(applyClockMaskEdit("19:7", "19:").state, "invalid");
assert.match(applyClockMaskEdit("19:7", "19:").error, /0–5/);
assert.equal(applyClockMaskEdit("19:6", "19:").state, "invalid");
assert.equal(typeClockInto("19:", "19:7"), "19:");
assert.equal(typeClockInto("19:", "19:5"), "19:5");
assert.equal(typeClockInto("19:5", "19:50"), "19:50");
assert.equal(applyClockMaskEdit("19:60", "19:6").state, "invalid");
assert.equal(applyClockMaskEdit("197", "").state, "invalid"); // 純數字貼上 19:7 亦擋

/* 45. P2：排課兩個對話框把外層錯誤傳給 ClockMaskInput，避免同一句紅字印兩次 */
for (const name of ["SessionFormDialog.tsx", "BatchGenerateDialog.tsx"]) {
  const src = readSource(`../src/app/admin/schedule/${name}`);
  assert.ok(
    /invalid=\{Boolean\(fieldErrors\.start_time\)\}/.test(src),
    `${name} 開始時間未傳 invalid`
  );
  assert.ok(
    /invalid=\{Boolean\(fieldErrors\.end_time\)\}/.test(src),
    `${name} 結束時間未傳 invalid`
  );
}


console.log(
  "PASS 空→合法 ／ 1111→11:11 ／ 分:秒永不出現 :60 ／ abc→報錯 ／ 全形1：15：30→75:30 ／ " +
    "空白trim ／ 4:2→報錯 ／ parseClockMask ／ maskClockInput ／ 跨日不比較 ／ " +
    "禮品整數 ／ 海外電話 ／ 逐鍵1111、630、45 ／ 逐鍵1930、0930、930 ／ " +
    "退格11:11、6:30、19:30 ／ 貼上4:2、19:3→報錯 ／ 第7位→太長 ／ 年齡組別35 - 39 ／ e、1.5→NaN ／ " +
    "完賽時間逐鍵7530、11530、11630 ／ 逐鍵101930→10:19:30、235959→23:59:59、105930→10:59:30 ／ " +
    "7560→7:56:0（不留756:0）／ 6位完賽全量50400筆逐鍵全過 ／ 退格補秒第一位只可0–5 ／ " +
    "純兩位數→解析失敗 ／ 貼上75:30、1:15:30→4530 ／ 1:60:00→2:00:00、170:70→171:10 ／ " +
    "25:00:00、24:00:00→報錯 ／ 站點170:70、120:32、7560→擋且不入框 ／ 站點30:30→1830 ／ " +
    "時:分2400、1960、25:00→擋 ／ 排課invalid不重複紅字 ／ extra_metrics 100–199分逐鍵全過 ／ " +
    "API上限86399 ／ 排課用ClockMaskInput ／ 完賽數據maxSeconds統一 ／ " +
    "既有1:40:00退格改秒→1:40:05（不再變1:00:05）"
);
