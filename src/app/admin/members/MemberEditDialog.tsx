"use client";

import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { normalizePhoneIntl } from "@/lib/profile-fields";
import { Modal, ErrorBanner } from "./ui";
import {
  isOkEnvelope,
  parseError,
  type MemberRole,
  type MemberRow,
  type MemberStatus,
} from "./types";

/**
 * 編輯會員：display_name / phone / role / status / status_reason
 * 只有狀態選 suspended 或 disabled 時才顯示「原因」欄，避免正常帳號夾帶無意義原因。
 * 存檔走 PATCH /api/admin/members（body: { userId, ...變更欄位 }）。
 */
export function MemberEditDialog({
  member,
  onClose,
  onSaved,
}: {
  member: MemberRow & { phone?: string | null };
  onClose: () => void;
  onSaved: (member: MemberRow) => void;
}) {
  const [name, setName] = useState(member.display_name ?? "");
  const [phone, setPhone] = useState(member.phone ?? "");
  const [role, setRole] = useState<MemberRole>(member.role);
  const [status, setStatus] = useState<MemberStatus>(member.status);
  const [reason, setReason] = useState(member.status_reason ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const needsReason = status !== "active";

  async function submit() {
    setError(null);
    setFields({});

    /*
     * 電話是選填，但填了就要是 7–15 位數字（港澳／內地／海外都收）。
     * 原本只 trim 就送出，後端亦只限長度 → 「abc」會被真的寫進 profiles。
     *
     * 2026-12-13 第三方驗證：舊會員的電話可能是舊口徑（例如只剩 5 位、
     * 或帶奇怪分隔符）。管理員只改名稱／狀態時，電話未改動就放行，
     * 唔准因為一個不相干的舊欄位卡死整個儲存。
     */
    const trimmedPhone = phone.trim();
    const originalPhone = (member.phone ?? "").trim();
    const phoneChanged = trimmedPhone !== originalPhone;
    const normalizedPhone =
      trimmedPhone === "" ? null : normalizePhoneIntl(trimmedPhone);
    if (phoneChanged && trimmedPhone !== "" && normalizedPhone === null) {
      setFields({
        phone: "電話請填 7–15 位數字（可加 +、-、空格，支援港澳、內地及海外）。",
      });
      return;
    }

    setSaving(true);

    const payload: Record<string, unknown> = {
      userId: member.member_id,
      display_name: name.trim(),
      role,
      status,
    };
    if (trimmedPhone === "" && originalPhone !== "") {
      payload.phone = "";
    } else if (normalizedPhone && normalizedPhone !== originalPhone) {
      payload.phone = normalizedPhone;
    }
    if (needsReason) payload.status_reason = reason.trim();

    try {
      const res = await fetch("/api/admin/members", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body: unknown = await res.json();

      if (!res.ok || !isOkEnvelope<{ member?: MemberRow }>(body)) {
        const parsed = parseError(body, "儲存會員資料失敗。");
        setError(parsed.error);
        setFields(parsed.fields ?? {});
        return;
      }

      const updated: MemberRow = body.data.member ?? {
        ...member,
        display_name: name.trim() || null,
        role,
        status,
        status_reason: needsReason ? reason.trim() || null : null,
      };
      onSaved(updated);
      onClose();
    } catch {
      setError("網路錯誤，請稍後再試。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="編輯會員"
      description={`${member.display_name?.trim() || member.email || "（未具名會員）"} · ${member.email ?? "無電郵"}`}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="btn-base btn-ghost"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={saving}
            className="btn-base btn-cobalt"
          >
            {saving ? (
              <>
                <Loader2 size={16} className="animate-spin" /> 儲存中…
              </>
            ) : (
              <>
                <Save size={16} /> 儲存變更
              </>
            )}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <ErrorBanner message={error} />}

        <div>
          <label className="label" htmlFor="member-edit-name">
            顯示名稱
          </label>
          <input
            id="member-edit-name"
            className="field"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例：陳大文"
            data-autofocus
          />
          {fields.display_name && (
            <p className="mt-1 text-xs text-red-300">{fields.display_name}</p>
          )}
        </div>

        <div>
          <label className="label" htmlFor="member-edit-phone">
            電話
          </label>
          <input
            id="member-edit-phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            className="field"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder={member.phone ? "留空可清除電話" : "未設定（留空表示不變更）"}
            maxLength={30}
          />
          {fields.phone && <p className="mt-1 text-xs text-red-300">{fields.phone}</p>}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="member-edit-role">
              角色
            </label>
            <select
              id="member-edit-role"
              className="field"
              value={role}
              onChange={(event) => setRole(event.target.value as MemberRole)}
            >
              <option value="member">會員</option>
              <option value="admin">管理員</option>
            </select>
            {fields.role && <p className="mt-1 text-xs text-red-300">{fields.role}</p>}
          </div>

          <div>
            <label className="label" htmlFor="member-edit-status">
              狀態
            </label>
            <select
              id="member-edit-status"
              className="field"
              value={status}
              onChange={(event) => setStatus(event.target.value as MemberStatus)}
            >
              <option value="active">正常</option>
              <option value="suspended">停權</option>
              <option value="disabled">停用</option>
            </select>
            {fields.status && <p className="mt-1 text-xs text-red-300">{fields.status}</p>}
          </div>
        </div>

        {needsReason && (
          <div>
            <label className="label" htmlFor="member-edit-reason">
              狀態原因
            </label>
            <textarea
              id="member-edit-reason"
              className="field min-h-[84px]"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="例：多次提交重複紀錄"
              maxLength={200}
            />
            <p className="mt-1 text-xs text-white/50">
              會顯示在詳情抽屜，供其他管理員理解停權依據。
            </p>
            {fields.status_reason && (
              <p className="mt-1 text-xs text-red-300">{fields.status_reason}</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
