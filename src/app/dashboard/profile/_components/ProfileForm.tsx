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
      const { error } = await supabase
        .from("profiles")
        .update({ display_name: name.trim() || null, phone: tel.trim() || null })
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
          />
        </div>

        <div>
          <label className="label" htmlFor="pf-phone">電話</label>
          <input
            id="pf-phone"
            className="field min-h-11"
            value={tel}
            onChange={(e) => setTel(e.target.value)}
            maxLength={20}
            inputMode="tel"
            autoComplete="tel"
          />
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
