"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Lock, Mail, ArrowRight, User as UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { getSupabase } from "@/lib/supabase/client";

type Mode = "login" | "register" | "forgot";

/** Girişten sonra dönülecek sayfa (?next=/invite/...) — yalnızca site içi yollar */
function nextPath(): string {
  if (typeof window === "undefined") return "/portfolio";
  const n = new URLSearchParams(window.location.search).get("next") ?? "";
  return n.startsWith("/") && !n.startsWith("//") ? n : "/portfolio";
}


/**
 * Supabase kayıt / şifre sıfırlama kartı (/register, /forgot-password).
 * Giriş, platformlar arası ortak giriş tasarımında (login-kit) yapılır.
 */
export function CloudAuthCard({ initialMode }: { initialMode: Exclude<Mode, "login"> }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  // Zaten oturum varsa (veya e-posta onay bağlantısından dönüldüyse) uygulamaya geç
  useEffect(() => {
    const sb = getSupabase();
    sb.auth.getSession().then(({ data }) => {
      if (data.session) router.replace(nextPath());
    });
    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) router.replace(nextPath());
    });
    if (new URLSearchParams(window.location.search).get("confirmed") === "1") {
      setInfo("E-posta adresiniz onaylandı. Giriş yapabilirsiniz.");
    }
    return () => sub.subscription.unsubscribe();
  }, [router]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email") ?? "").trim();
    const password = String(f.get("password") ?? "");
    const fullName = String(f.get("fullName") ?? "").trim();
    const sb = getSupabase();
    setBusy(true);
    setError("");
    setInfo("");
    try {
      if (mode === "login") {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        router.replace(nextPath());
      } else if (mode === "register") {
        if (password.length < 8) throw new Error("Şifre en az 8 karakter olmalı.");
        const { data, error } = await sb.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo:
              nextPath() === "/portfolio"
                ? `${window.location.origin}/login?confirmed=1`
                : `${window.location.origin}${nextPath()}`,
          },
        });
        if (error) throw error;
        if (data.session) {
          router.replace(nextPath());
        } else {
          setInfo(`${email} adresine bir onay bağlantısı gönderdik. Bağlantıya tıkladıktan sonra giriş yapabilirsiniz.`);
        }
      } else {
        const { error } = await sb.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        setInfo(`${email} adresine şifre sıfırlama bağlantısı gönderdik. Gelen kutunuzu (ve gereksiz klasörünü) kontrol edin.`);
      }
    } catch (err) {
      setError(translateAuthError(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  const title = mode === "login" ? "Hoş Geldiniz" : mode === "register" ? "Hesap Oluştur" : "Şifremi Unuttum";
  const sub =
    mode === "login"
      ? "Devam etmek için giriş yapın."
      : mode === "register"
        ? "Verileriniz hesabınızda güvenle saklanır, her cihazdan erişilir."
        : "E-posta adresinizi girin, sıfırlama bağlantısı gönderelim.";

  return (
    <div className="rounded-2xl border border-border bg-white p-6 shadow-medium">
      <h2 className="font-display text-xl font-extrabold text-text tracking-tight mb-1">{title}</h2>
      <p className="text-sm text-text2 mb-5">{sub}</p>

      {info && <div className="mb-4 rounded-lg border border-accent/30 bg-accent/8 px-3 py-2 text-sm text-text">{info}</div>}
      {error && <div className="mb-4 rounded-lg border border-red/30 bg-red/8 px-3 py-2 text-sm text-red">{error}</div>}

      <form onSubmit={submit} className="space-y-4">
        {mode === "register" && (
          <Field label="Ad Soyad">
            <div className="relative">
              <UserIcon size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
              <Input name="fullName" required className="pl-10 h-11" placeholder="Adınız Soyadınız" autoComplete="name" />
            </div>
          </Field>
        )}
        <Field label="E-posta">
          <div className="relative">
            <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
            <Input type="email" name="email" required className="pl-10 h-11" placeholder="ornek@firma.com" autoComplete="email" />
          </div>
        </Field>
        {mode !== "forgot" && (
          <Field label="Şifre">
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text3" />
              <Input
                type="password"
                name="password"
                required
                minLength={mode === "register" ? 8 : undefined}
                className="pl-10 h-11"
                placeholder="••••••••"
                autoComplete={mode === "register" ? "new-password" : "current-password"}
              />
            </div>
          </Field>
        )}
        {mode === "login" && (
          <div className="flex justify-end text-sm pt-1">
            <button type="button" onClick={() => setMode("forgot")} className="text-accent hover:underline font-semibold">
              Şifremi unuttum
            </button>
          </div>
        )}
        <Button variant="accent" size="lg" className="w-full" type="submit" disabled={busy}>
          {busy ? "Lütfen bekleyin…" : mode === "login" ? "Giriş Yap" : mode === "register" ? "Hesap Oluştur" : "Bağlantı Gönder"}
          {!busy && <ArrowRight size={14} />}
        </Button>
      </form>

      <p className="text-xs text-text3 mt-5 text-center">
        {mode === "login" ? (
          <>
            Hesabın yok mu?{" "}
            <button type="button" onClick={() => setMode("register")} className="text-accent font-bold hover:underline">
              Hemen kayıt ol →
            </button>
          </>
        ) : (
          <button type="button" onClick={() => router.push("/login")} className="text-accent font-bold hover:underline">
            ← Girişe dön
          </button>
        )}
      </p>
    </div>
  );
}

export function translateAuthError(msg: string): string {
  const m = msg.toLowerCase();
  if (m.includes("invalid login credentials")) return "E-posta veya şifre hatalı.";
  if (m.includes("email not confirmed")) return "E-posta adresiniz henüz onaylanmadı. Gelen kutunuzdaki bağlantıya tıklayın.";
  if (m.includes("user already registered")) return "Bu e-posta ile zaten bir hesap var. Giriş yapın.";
  if (m.includes("password should be at least")) return "Şifre çok kısa.";
  if (m.includes("rate limit") || m.includes("too many")) return "Çok fazla deneme yapıldı. Biraz bekleyip tekrar deneyin.";
  if (m.includes("failed to fetch") || m.includes("network")) return "Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin.";
  return msg;
}
