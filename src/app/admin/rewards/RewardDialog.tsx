"use client";

import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { AssetUploader } from "@/components/AssetUploader";
import { AdminError, AdminModal, Field } from "@/components/admin/ui";
import { FetchError, postJson } from "@/lib/fetch-json";
import { parseStrictInteger } from "@/lib/admin-form-validation";
import type { MerchantOption, RewardInput, RewardRow, RewardStatus } from "./types";

/**
 * 新增／編輯同一支表單。
 *  - 總庫存、每人上限留空 → 送 null（不限量／不限次）
 *  - 積分價與庫存都由後端再驗一次；欄位錯誤以 fields 回填
 *  - 圖片沿用 AssetUploader（kind="reward"，存 site-assets/rewards/）
 */
export function RewardDialog({
  reward,
  merchants,
  onClose,
  onSaved,
}: {
  reward?: RewardRow;
  merchants: MerchantOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const editing = Boolean(reward);
  const [name, setName] = useState(reward?.name ?? "");
  const [description, setDescription] = useState(reward?.description ?? "");
  const [pointsCost, setPointsCost] = useState(
    reward ? String(reward.points_cost) : ""
  );
  const [stockTotal, setStockTotal] = useState(
    reward?.stock_total === null || reward?.stock_total === undefined
      ? ""
      : String(reward.stock_total)
  );
  const [perUserLimit, setPerUserLimit] = useState(
    reward?.per_user_limit === null || reward?.per_user_limit === undefined
      ? ""
      : String(reward.per_user_limit)
  );
  /*
   * ISSUE-42：新增禮品時原本預設 merchants[0]，而 merchant_public_list 的順序
   * 會讓「Metal Gym Room」排第一（非自營），站主很容易手滑把自營禮品掛到外部商戶。
   * 改成優先預設「名稱含 MSW／自營」的那一間，找不到才退回第一筆。
   */
  const defaultMerchantId = (() => {
    if (reward?.merchant_id) return reward.merchant_id;
    const selfRun = merchants.find((m) => /MSW/i.test(m.name));
    return selfRun?.id ?? merchants[0]?.id ?? "";
  })();
  const [merchantId, setMerchantId] = useState(defaultMerchantId);
  const [sortOrder, setSortOrder] = useState(String(reward?.sort_order ?? 0));
  const [status, setStatus] = useState<RewardStatus>(reward?.status ?? "active");
  const [imagePath, setImagePath] = useState<string | null>(reward?.image_path ?? null);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  /** 正在編輯的禮品若綁著已停用商戶，補一個選項，否則下拉會自動跳到第一間 */
  const options: MerchantOption[] = [...merchants];
  if (reward?.merchant && !options.some((m) => m.id === reward.merchant!.id)) {
    options.unshift(reward.merchant);
  }

  /**
   * 只接受純整數字串（可負）；小數、1e3、abc 一律回 NaN。
   * 2026-12-13 第三方驗證：輸入框原本用 type="number"，瀏覽器會把
   * `e`／`1e3`／`1.5`／`abc` 吞成空字串，於是亂填被當成「留空」靜默送 null。
   * 改回 type="text" 後，這裡真的收到原始字串，再由 parseStrictInteger 擋。
   */
  const toIntOrNull = parseStrictInteger;

  async function submit() {
    setError(null);
    setFields({});

    const points = toIntOrNull(pointsCost);
    const stock = toIntOrNull(stockTotal);
    const limit = toIntOrNull(perUserLimit);
    const sort = toIntOrNull(sortOrder);

    const payload: RewardInput & { action: string; id?: string } = {
      action: editing ? "update" : "create",
      id: reward?.id,
      name: name.trim(),
      description: description.trim(),
      points_cost: Number.isNaN(points as number) ? null : points,
      stock_total: Number.isNaN(stock as number) ? null : stock,
      per_user_limit: Number.isNaN(limit as number) ? null : limit,
      merchant_id: merchantId,
      status,
      sort_order: sort === null || Number.isNaN(sort) ? 0 : sort,
      image_path: imagePath,
    };

    // 先做一次前端檢查，避免白打一趟；真正權威仍是後端
    const local: Record<string, string> = {};
    if (!payload.name) local.name = "請填禮品名稱。";
    if (points === null || Number.isNaN(points) || points < 0 || points > 1_000_000) {
      local.points_cost = "積分價請填 0–1,000,000 的整數。";
    }
    if (stock !== null && (Number.isNaN(stock) || stock < 0 || stock > 1_000_000)) {
      local.stock_total = "總庫存請填 0–1,000,000 的整數，或留空表示不限量。";
    }
    if (limit !== null && (Number.isNaN(limit) || limit < 1 || limit > 1_000_000)) {
      local.per_user_limit = "每人上限請填 1–1,000,000 的整數，或留空表示不限。";
    }
    if (sort !== null && (Number.isNaN(sort) || Math.abs(sort) > 9999)) {
      local.sort_order = "排序請填 -9999–9999 的整數。";
    }
    if (!payload.merchant_id) local.merchant_id = "請選擇核銷商戶。";
    if (Object.keys(local).length > 0) {
      setFields(local);
      return;
    }

    setPending(true);
    try {
      const data = await postJson<{ message?: string }>("/api/admin/rewards", payload);
      onSaved(data.message ?? (editing ? "禮品已更新。" : "禮品已新增。"));
      onClose();
    } catch (err) {
      if (err instanceof FetchError) {
        setError(err.message);
        if (err.fields) setFields(err.fields);
      } else {
        setError("網路錯誤，請稍後再試。");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <AdminModal
      title={editing ? `編輯禮品：${reward?.name}` : "新增禮品"}
      description="積分價與庫存由伺服器再驗一次；留空的庫存代表不限量。"
      onClose={() => {
        if (!pending) onClose();
      }}
      dismissible={!pending}
      width="max-w-2xl"
      footer={
        <>
          <button type="button" onClick={onClose} disabled={pending} className="btn-base btn-ghost">
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={pending}
            className="btn-base btn-cobalt"
          >
            {pending ? (
              <>
                <Loader2 size={16} className="animate-spin" /> 儲存中…
              </>
            ) : (
              <>
                <Save size={16} /> {editing ? "儲存變更" : "新增禮品"}
              </>
            )}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <AdminError message={error} onDismiss={() => setError(null)} />}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="禮品名稱" htmlFor="reward-name" error={fields.name} className="sm:col-span-2">
            <input
              id="reward-name"
              className="field"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：MSW 運動毛巾"
              data-autofocus
            />
          </Field>

          <Field
            label="說明"
            htmlFor="reward-desc"
            hint="會員在兌換頁看到的補充說明，可留空。"
            error={fields.description}
            className="sm:col-span-2"
          >
            <textarea
              id="reward-desc"
              className="field min-h-20"
              value={description}
              maxLength={500}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="尺寸、材質、領取地點等"
            />
          </Field>

          <Field label="積分價" htmlFor="reward-cost" error={fields.points_cost}>
            <input
              id="reward-cost"
              className="field"
              type="text"
              inputMode="numeric"
              value={pointsCost}
              onChange={(event) => setPointsCost(event.target.value)}
              placeholder="例如 500"
            />
          </Field>

          <Field
            label="總庫存"
            htmlFor="reward-stock"
            hint="留空＝不限量（電子券）。已兌換的數量不會因調低總量而消失。"
            error={fields.stock_total}
          >
            <input
              id="reward-stock"
              className="field"
              type="text"
              inputMode="numeric"
              value={stockTotal}
              onChange={(event) => setStockTotal(event.target.value)}
              placeholder="留空＝不限量"
            />
          </Field>

          <Field
            label="每人上限"
            htmlFor="reward-limit"
            hint="留空＝不限。只計待審批／待領取／已完成。"
            error={fields.per_user_limit}
          >
            <input
              id="reward-limit"
              className="field"
              type="text"
              inputMode="numeric"
              value={perUserLimit}
              onChange={(event) => setPerUserLimit(event.target.value)}
              placeholder="留空＝不限"
            />
          </Field>

          <Field label="核銷商戶" htmlFor="reward-merchant" error={fields.merchant_id}>
            <select
              id="reward-merchant"
              className="field"
              value={merchantId}
              onChange={(event) => setMerchantId(event.target.value)}
            >
              <option value="">請選擇商戶</option>
              {options.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label="排序"
            htmlFor="reward-sort"
            hint="數字越小越前；同分再依建立時間新到舊。"
            error={fields.sort_order}
          >
            <input
              id="reward-sort"
              className="field"
              type="text"
              /* 排序收 -9999–9999；手機 numeric 鍵盤沒有負號，改用 text 鍵盤 */
              inputMode="text"
              value={sortOrder}
              onChange={(event) => setSortOrder(event.target.value)}
            />
          </Field>

          <Field label="狀態" htmlFor="reward-status" error={fields.status}>
            <select
              id="reward-status"
              className="field"
              value={status}
              onChange={(event) => setStatus(event.target.value as RewardStatus)}
            >
              <option value="active">上架（會員可見、可兌換）</option>
              <option value="inactive">下架（會員看不到）</option>
            </select>
          </Field>

          <div className="sm:col-span-2">
            <Field
              label="禮品圖片"
              hint="未上傳也可以儲存，列表會顯示「未設定圖片」。"
              error={fields.image_path}
            >
              <AssetUploader
                kind="reward"
                aspect="1/1"
                value={imagePath}
                onChange={setImagePath}
                disabled={pending}
              />
            </Field>
          </div>
        </div>
      </div>
    </AdminModal>
  );
}
