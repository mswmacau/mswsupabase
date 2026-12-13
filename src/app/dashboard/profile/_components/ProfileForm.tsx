"use client";

/**
 * src/app/dashboard/profile/_components/ProfileForm.tsx
 *
 * 個人資料（ISSUE-77）：顯示名稱／電話／密碼。
 * · 名稱與電話：直接更新自己的 profiles 列（RLS `profiles_update_own` 已存在），
 *   不新增 API、不改契約。
 * · 密碼：先用 signInWithPassword 驗舊密碼，成功才 updateUser；失敗沿用既有句式。
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { normalizePhoneIntl } from "@/lib/profile-fields";

export function ProfileForm({
  email,
  displayName,
  phone,
}: {
  email: string;
  displayName: string;
  phone: string;
}) {
  const router = useRouter();
  const [name, setName] = useState(displayName);
  const [tel, setTel] = useState(phone);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);
  const [profileFields, setProfileFields] = useState<Record<string, string>>({});
  const [savingProfile, setSavingProfile] = useState(false);

  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [savingPw, setSavingPw] = useState(false);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (savingProfile) return;

    /*
     * 個人資料原本完全沒有前端驗證：電話「abc」會直接寫入 profiles，
     * 顯示名稱 1 個字也照收。
     *
     * 2026-12-13 第三方驗證修正：
     *   · 電話改用 7–15 位數字（港澳／內地／海外都收），唔好硬鎖澳門 8 位
     *   · 舊資料本身只有 1 個字的顯示名稱，未改動就放行，
     *     否則管理員／會員只改電話也會被卡死
     *   · 電話同理：舊號碼可能是舊口徑（例如只剩 5 位），未改動就放行，
     *     而且不送出（見下方 patch），免得把原有號碼覆蓋成 null
     */
    const nextErrors: Record<string, string> = {};
    const trimmedName = name.trim();
    const originalName = displayName.trim();
    if (
      trimmedName !== "" &&
      trimmedName !== originalName &&
      (trimmedName.length < 2 || trimmedName.length > 40)
    ) {
      nextErrors.name = "顯示名稱需 2–40 個字（留空表示不設定）。";
    }
    const trimmedTel = tel.trim();
    const originalTel = phone.trim();
    const telChanged = trimmedTel !== originalTel;
    const normalizedTel = trimmedTel === "" ? null : normalizePhoneIntl(trimmedTel);
    if (telChanged && trimmedTel !== "" && normalizedTel === null) {
      nextErrors.phone = "電話請填 7–15 位數字（可加 +、-、空格，支援港澳、內地及海外）。";
    }
    setProfileFields(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setProfileErr("請先修正以下欄位。");
      setProfileMsg(null);
      return;
    }

    const supabase = createClient();
    if (!supabase) {
      setProfileErr("尚未連接 Supabase，請稍後再試。");
      return;
    }
    setSavingProfile(true);
    setProfileErr(null);
    setProfileMsg(null);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setProfileErr("登入逾期，請重新登入。");
        return;
      }
      const patch: { display_name: string | null; phone?: string | null } = {
        display_name: trimmedName || null,
      };
      // 電話未改動就不送：舊號碼可能不符新口徑，硬送正規化結果（null）會清掉原有資料
      if (telChanged) patch.phone = normalizedTel;
      const { error } = await supabase
        .from("profiles")
        .update(patch)
        .eq("id", user.id);
      if (error) {
        setProfileErr("儲存失敗，請稍後再試。");
        return;
      }
      setProfileMsg("已儲存。");
      router.refresh();
    } catch {
      setProfileErr("網路中斷，請檢查連線後再試。");
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    if (savingPw) return;
    setPwErr(null);
    setPwMsg(null);
    if (newPw.length < 8) {
      setPwErr("密碼至少 8 個字元。");
      return;
    }
    if (newPw !== confirmPw) {
      setPwErr("兩次輸入的密碼不一致。");
      return;
    }
    const supabase = createClient();
    if (!supabase) {
      setPwErr("尚未連接 Supabase，請稍後再試。");
      return;
    }
    setSavingPw(true);
    try {
      const { error: signErr } = await supabase.auth.signInWithPassword({
        email,
        password: oldPw,
      });
      if (signErr) {
        setPwErr("舊密碼不正確。");
        return;
      }
      const { error } = await supabase.auth.updateUser({ password: newPw });
      if (error) {
        setPwErr(error.message || "更新失敗，請稍後再試。");
        return;
      }
      setOldPw("");
      setNewPw("");
      setConfirmPw("");
      setPwMsg("密碼已更新。");
    } catch {
      setPwErr("網路中斷，請檢查連線後再試。");
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={saveProfile} className="card-dark space-y-4 p-6" noValidate>
        <h2 className="text-lg font-black tracking-tight">個人資料</h2>

        {profileErr && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{profileErr}</span>
          </div>
        )}
        {profileMsg && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{profileMsg}</span>
          </div>
        )}

        <div>
          <label className="label" htmlFor="pf-name">顯示名稱</label>
          <input
            id="pf-name"
            className="field min-h-11"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            autoComplete="nickname"
            aria-invalid={profileFields.name ? true : undefined}
            aria-describedby={profileFields.name ? "pf-name-err" : undefined}
          />
          {profileFields.name && (
            <p id="pf-name-err" role="alert" className="mt-1 text-xs text-red-300">
              {profileFields.name}
            </p>
          )}
        </div>

        <div>
          <label className="label" htmlFor="pf-phone">電話</label>
          <input
            id="pf-phone"
            type="tel"
            className="field min-h-11"
            value={tel}
            onChange={(e) => setTel(e.target.value)}
            maxLength={30}
            inputMode="tel"
            autoComplete="tel"
            aria-invalid={profileFields.phone ? true : undefined}
            aria-describedby={profileFields.phone ? "pf-phone-err" : undefined}
          />
          {profileFields.phone && (
            <p id="pf-phone-err" role="alert" className="mt-1 text-xs text-red-300">
              {profileFields.phone}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={savingProfile}
          className="btn-base btn-vital min-h-11 w-full sm:w-auto sm:px-5"
        >
          {savingProfile ? <Loader2 size={16} className="animate-spin" /> : null} 儲存
        </button>
      </form>

      <form onSubmit={savePassword} className="card-dark space-y-4 p-6" noValidate>
        <h2 className="text-lg font-black tracking-tight">更改密碼</h2>

        {pwErr && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{pwErr}</span>
          </div>
        )}
        {pwMsg && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{pwMsg}</span>
          </div>
        )}

        <div>
          <label className="label" htmlFor="pf-old">舊密碼</label>
          <input
            id="pf-old"
            type="password"
            className="field min-h-11"
            value={oldPw}
            onChange={(e) => setOldPw(e.target.value)}
            autoComplete="current-password"
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="pf-new">新密碼</label>
          <input
            id="pf-new"
            type="password"
            className="field min-h-11"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            autoComplete="new-password"
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="pf-confirm">確認新密碼</label>
          <input
            id="pf-confirm"
            type="password"
            className="field min-h-11"
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
            autoComplete="new-password"
            required
          />
        </div>

        <button
          type="submit"
          disabled={savingPw}
          className="btn-base btn-vital min-h-11 w-full sm:w-auto sm:px-5"
        >
          {savingPw ? <Loader2 size={16} className="animate-spin" /> : null} 儲存
        </button>
      </form>
    </div>
  );
}
