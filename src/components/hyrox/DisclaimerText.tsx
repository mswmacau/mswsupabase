/**
 * src/components/hyrox/DisclaimerText.tsx — 免責聲明全文（凍結文案渲染）
 *
 * 文字來源只有一個：shared.ts 的 DISCLAIMER_INTRO / DISCLAIMER_CLAUSES。
 * 本檔只負責排版，不得在此改寫任何字（連標點都不行）。
 *
 * 2026-12-08（Wave 4C）：後台可用 registration_config.copy.disclaimer_text 覆寫全文。
 * 有 customText 時按「空行」分段、段內保留換行（whitespace-pre-line）渲染；
 * 沒有（空字串／undefined）時沿用原本的 INTRO + CLAUSES，舊場次外觀零變化。
 */

import { DISCLAIMER_CLAUSES, DISCLAIMER_INTRO } from "./shared";

export function DisclaimerText({
  className = "",
  customText,
}: {
  className?: string;
  /** 管理員自訂的免責聲明全文；空白字串視同未設定 */
  customText?: string | null;
}) {
  const custom = typeof customText === "string" ? customText.trim() : "";
  if (custom !== "") {
    // 空行（含只有空白的行）分段；段內單行換行保留
    const blocks = custom
      .split(/\n\s*\n/)
      .map((b) => b.trim())
      .filter((b) => b !== "");

    return (
      <div className={`min-w-0 space-y-3 ${className}`}>
        {blocks.map((block, index) => (
          <p
            key={`${index}-${block.slice(0, 8)}`}
            className="whitespace-pre-line break-words text-sm leading-relaxed text-white/80"
          >
            {block}
          </p>
        ))}
      </div>
    );
  }

  return (
    <div className={`min-w-0 space-y-3 ${className}`}>
      <p className="break-words text-sm leading-relaxed text-white/80">
        {DISCLAIMER_INTRO}
      </p>
      {DISCLAIMER_CLAUSES.map((clause) => (
        // 條文本身已自帶「1. 」編號，這裡刻意不用 <ol> 以免編號重複
        <p
          key={clause.slice(0, 12)}
          className="break-words text-sm leading-relaxed text-white/75"
        >
          {clause}
        </p>
      ))}
    </div>
  );
}
