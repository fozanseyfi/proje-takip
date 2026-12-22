"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoginKitPage } from "@/components/auth/login-kit";
import { LOGIN_PLATFORM } from "@/lib/login-platform";
import { useStore } from "@/lib/store";
import { isCloudMode, getSupabase } from "@/lib/supabase/client";
import { translateAuthError } from "@/components/auth/cloud-auth-card";

/*
 * Giriş sayfası. Görünüm bütün platformlarda ortak (components/auth/login-kit.tsx);
 * bu platforma özgü tanıtım ve ekranlar lib/login-platform.tsx'te.
 *
 * Bulut modu (Supabase): e-posta + şifre ile gerçek giriş.
 * Yerel mod: şifre kontrolü yok, e-posta ile oturum açılır.
 */
export default function LoginPage() {
  return isCloudMode() ? <CloudLogin /> : <LocalLogin />;
}

/** Girişten sonra dönülecek sayfa (?next=/invite/...) — yalnızca site içi yollar */
function nextPath(): string {
  if (typeof window === "undefined") return "/portfolio";
  const n = new URLSearchParams(window.location.search).get("next") ?? "";
  return n.startsWith("/") && !n.startsWith("//") ? n : "/portfolio";
}

function CloudLogin() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | undefined>();

  useEffect(() => {
    const sb = getSupabase();
    // Oturum zaten açıksa (veya e-posta onay bağlantısından dönüldüyse) uygulamaya geç
    sb.auth.getSession().then(({ data }) => {
      if (data.session) router.replace(nextPath());
    });
    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      if (session && event === "SIGNED_IN") router.replace(nextPath());
    });
    const q = new URLSearchParams(window.location.search);
    if (q.get("confirmed") === "1") setNote("E-posta adresiniz onaylandı. Giriş yapabilirsiniz.");
    if (q.get("reset") === "1") setNote("Şifreniz güncellendi. Yeni şifrenizle giriş yapın.");
    return () => sub.subscription.unsubscribe();
  }, [router]);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setPending(true);
    setError(null);
    const { error } = await getSupabase().auth.signInWithPassword({
      email: String(f.get("email") ?? "").trim(),
      password: String(f.get("password") ?? ""),
    });
    setPending(false);
    if (error) {
      setError(translateAuthError(error.message));
      return;
    }
    router.replace(nextPath());
  }

  return (
    <LoginKitPage
      platform={{ ...LOGIN_PLATFORM, links: { ...LOGIN_PLATFORM.links, register: nextPath() === "/portfolio" ? "/register" : `/register?next=${encodeURIComponent(nextPath())}` } }}
      form={{ onSubmit, pending, error, note }}
    />
  );
}

function LocalLogin() {
  const router = useRouter();
  const login = useStore((s) => s.login);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = new FormData(e.currentTarget).get("email");
    login(typeof email === "string" ? email : undefined);
    router.push("/portfolio");
  }

  return (
    <LoginKitPage
      platform={LOGIN_PLATFORM}
      form={{ onSubmit, defaultEmail: "ozan.seyfi@kontrolmatik.com", defaultPassword: "demo" }}
    />
  );
}
