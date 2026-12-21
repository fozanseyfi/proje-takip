"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { getSupabase, isCloudMode } from "@/lib/supabase/client";
import { translateAuthError } from "@/components/auth/cloud-auth-card";

/**
 * Şifre sıfırlama bağlantısının açtığı sayfa. Supabase istemcisi URL'deki kodu
 * oturuma çevirir; kullanıcı yeni şifresini belirler.
 */
export default function ResetPasswordPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isCloudMode()) {
      router.replace("/login");
      return;
    }
    const sb = getSupabase();
    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      if (session && (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN" || event === "INITIAL_SESSION")) setReady(true);
    });
    sb.auth.getSession().then(({ data }) => {
      if (data.session) setReady(true);
    });
    return () => sub.subscription.unsubscribe();
  }, [router]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const a = String(f.get("password") ?? "");
    const b = String(f.get("password2") ?? "");
    setError("");
    if (a.length < 8) return setError("Şifre en az 8 karakter olmalı.");
    if (a !== b) return setError("Şifreler eşleşmiyor.");
    setBusy(true);
    const sb = getSupabase();
    const { error } = await sb.auth.updateUser({ password: a });
    if (error) {
      setBusy(false);
      return setError(translateAuthError(error.message));
    }
    await sb.auth.signOut();
    router.replace("/login?reset=1");
  }

  return (
    <div className="w-full max-w-md rounded-2xl border border-border bg-white p-6 shadow-medium">
      <h2 className="font-display text-xl font-extrabold text-text tracking-tight mb-1">Yeni Şifre Belirle</h2>
      {!ready ? (
        <p className="text-sm text-text2">
          Bağlantı doğrulanıyor… Bu sayfayı şifre sıfırlama e-postasındaki bağlantıyla, sıfırlamayı istediğiniz
          tarayıcıda açmalısınız. Sorun devam ederse{" "}
          <Link href="/forgot-password" className="text-accent font-semibold hover:underline">
            yeni bağlantı isteyin
          </Link>
          .
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4 mt-4">
          {error && <div className="rounded-lg border border-red/30 bg-red/8 px-3 py-2 text-sm text-red">{error}</div>}
          <Field label="Yeni şifre">
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
              <Input type="password" name="password" required minLength={8} className="pl-10 h-11" autoComplete="new-password" />
            </div>
          </Field>
          <Field label="Yeni şifre (tekrar)">
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
              <Input type="password" name="password2" required minLength={8} className="pl-10 h-11" autoComplete="new-password" />
            </div>
          </Field>
          <Button variant="accent" size="lg" className="w-full" type="submit" disabled={busy}>
            {busy ? "Kaydediliyor…" : "Şifreyi Güncelle"}
          </Button>
        </form>
      )}
    </div>
  );
}
