"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Mail, Lock, User as UserIcon, ArrowRight, CheckCircle2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { getSupabase } from "@/lib/supabase/client";
import { translateAuthError } from "@/components/auth/cloud-auth-card";
import { errorText } from "@/lib/supabase/sync";
import { useStore } from "@/lib/store";

type Inv = {
  id: string;
  projectId: string;
  projectName: string;
  email: string;
  role: string;
  expiresAt?: string;
  acceptedAt?: string;
  inviterName?: string;
};

const ROLE_LABEL: Record<string, string> = {
  project_manager: "Proje Yöneticisi",
  field_engineer: "Saha Mühendisi",
  viewer: "Görüntüleyici",
};

/**
 * Bulut modunda davet kabulü.
 * E-postadaki bağlantı oturumu açık getirir (#access_token). Yeni kullanıcı ad +
 * şifre belirler; mevcut kullanıcı tek tıkla kabul eder.
 */
export function CloudInvite({ token }: { token: string }) {
  const [inv, setInv] = useState<Inv | null | undefined>(undefined);
  const [email, setEmail] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const sb = getSupabase();
    (async () => {
      // E-posta bağlantısından gelen oturum (implicit: #access_token=…&refresh_token=…)
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const at = hash.get("access_token");
      const rt = hash.get("refresh_token");
      if (at && rt) {
        await sb.auth.setSession({ access_token: at, refresh_token: rt });
        window.history.replaceState(null, "", window.location.pathname);
      }
      const hashErr = hash.get("error_description");
      if (hashErr) setError(hashErr.replace(/\+/g, " "));

      const { data } = await sb.rpc("get_invitation", { p_token: token });
      setInv((data as Inv | null) ?? null);

      const { data: s } = await sb.auth.getSession();
      const u = s.session?.user;
      setEmail(u?.email ?? null);
      // Davetle yeni oluşturulan hesabın henüz şifresi yok
      setNeedsPassword(Boolean(u && u.invited_at && !u.user_metadata?.password_set));
    })().catch((e) => setError(errorText(e)));
  }, [token]);

  async function accept(e?: React.FormEvent<HTMLFormElement>) {
    e?.preventDefault();
    const sb = getSupabase();
    setBusy(true);
    setError("");
    try {
      if (needsPassword && e) {
        const f = new FormData(e.currentTarget);
        const fullName = String(f.get("fullName") ?? "").trim();
        const password = String(f.get("password") ?? "");
        if (password.length < 8) throw new Error("Şifre en az 8 karakter olmalı.");
        const { data: up, error: upErr } = await sb.auth.updateUser({
          password,
          data: { full_name: fullName, password_set: true },
        });
        if (upErr) throw upErr;
        if (fullName && up.user) await sb.from("profiles").update({ full_name: fullName }).eq("id", up.user.id);
      }
      const { data: projectId, error: accErr } = await sb.rpc("accept_invitation", { p_token: token });
      if (accErr) throw accErr;
      if (typeof projectId === "string") useStore.setState({ currentProjectId: projectId });
      // Portföyde davetli proje mavi çerçeveyle görünür
      window.location.href = "/portfolio";
    } catch (err) {
      setError(translateAuthError(errorText(err)));
      setBusy(false);
    }
  }

  async function signOut() {
    const { signOutCloud } = await import("@/lib/supabase/session");
    await signOutCloud();
    window.location.reload();
  }

  const card = "w-full max-w-md rounded-2xl border border-border bg-white p-6 shadow-medium";

  if (inv === undefined) {
    return <div className={card}><p className="text-sm text-text3 animate-pulse">Davet kontrol ediliyor…</p></div>;
  }
  if (inv === null) {
    return (
      <div className={card}>
        <AlertTriangle size={32} className="text-yellow mb-2" />
        <h1 className="font-display text-xl font-bold">Davet bulunamadı</h1>
        <p className="text-sm text-text2 mt-2">Bağlantı geçersiz ya da davet iptal edilmiş. Sizi davet eden kişiden yeni davet isteyin.</p>
        <Link href="/login" className="inline-block mt-4 text-accent text-sm font-semibold hover:underline">Girişe git →</Link>
      </div>
    );
  }
  if (inv.acceptedAt) {
    return (
      <div className={card}>
        <CheckCircle2 size={32} className="text-green mb-2" />
        <h1 className="font-display text-xl font-bold">Davet kabul edilmiş</h1>
        <p className="text-sm text-text2 mt-2"><strong>{inv.projectName}</strong> projesine zaten katıldınız.</p>
        <Link href={email ? "/dashboard" : "/login"} className="inline-block mt-4 text-accent text-sm font-semibold hover:underline">
          {email ? "Projeye git →" : "Giriş yap →"}
        </Link>
      </div>
    );
  }

  const header = (
    <div className="mb-5">
      <Mail size={32} className="text-accent mb-2" />
      <h1 className="font-display text-xl font-bold">Proje daveti</h1>
      <p className="text-sm text-text2 mt-1">
        {inv.inviterName ? <><strong>{inv.inviterName}</strong> sizi </> : "Siz "}
        <strong>{inv.projectName}</strong> projesine <strong>{ROLE_LABEL[inv.role] ?? inv.role}</strong> olarak davet etti.
      </p>
    </div>
  );
  const err = error && <div className="mb-4 rounded-lg border border-red/30 bg-red/8 px-3 py-2 text-sm text-red">{error}</div>;

  // Oturum yok → giriş / kayıt (dönüşte bu sayfaya gelinir)
  if (!email) {
    const next = encodeURIComponent(`/invite/${token}`);
    return (
      <div className={card}>
        {header}
        {err}
        <p className="text-sm text-text2">
          Daveti kabul etmek için <strong>{inv.email}</strong> adresiyle giriş yapın. Hesabınız yoksa aynı adresle kayıt olun.
        </p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <Link href={`/login?next=${next}`}><Button variant="accent" className="w-full">Giriş yap</Button></Link>
          <Link href={`/register?next=${next}`}><Button variant="outline" className="w-full">Kayıt ol</Button></Link>
        </div>
      </div>
    );
  }

  // Farklı hesapla giriş yapılmış
  if (email.toLowerCase() !== inv.email.toLowerCase()) {
    return (
      <div className={card}>
        {header}
        <div className="rounded-lg border border-yellow/40 bg-yellow/10 px-3 py-2 text-sm text-text">
          Bu davet <strong>{inv.email}</strong> adresine gönderildi, ancak şu an <strong>{email}</strong> ile giriş yapmış durumdasınız.
        </div>
        <Button variant="accent" className="w-full mt-4" onClick={signOut}>Çıkış yap ve doğru hesapla gir</Button>
      </div>
    );
  }

  // Yeni hesap → ad + şifre belirle
  if (needsPassword) {
    return (
      <div className={card}>
        {header}
        {err}
        <form onSubmit={accept} className="space-y-4">
          <Field label="E-posta">
            <Input value={email} readOnly className="opacity-70" />
          </Field>
          <Field label="Ad Soyad">
            <div className="relative">
              <UserIcon size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
              <Input name="fullName" required className="pl-10 h-11" placeholder="Adınız Soyadınız" autoComplete="name" />
            </div>
          </Field>
          <Field label="Şifre belirleyin">
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
              <Input name="password" type="password" required minLength={8} className="pl-10 h-11" placeholder="En az 8 karakter" autoComplete="new-password" />
            </div>
          </Field>
          <Button variant="accent" size="lg" className="w-full" type="submit" disabled={busy}>
            {busy ? "Lütfen bekleyin…" : "Hesabı oluştur ve katıl"} {!busy && <ArrowRight size={14} />}
          </Button>
        </form>
      </div>
    );
  }

  // Mevcut hesap → tek tıkla kabul
  return (
    <div className={card}>
      {header}
      {err}
      <Button variant="accent" size="lg" className="w-full" disabled={busy} onClick={() => accept()}>
        {busy ? "Katılınıyor…" : "Daveti kabul et"} {!busy && <ArrowRight size={14} />}
      </Button>
    </div>
  );
}
