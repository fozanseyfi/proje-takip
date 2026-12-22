/**
 * Supabase tarayıcı istemcisi.
 *
 * NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY tanımlıysa uygulama
 * "bulut modunda" çalışır: gerçek e-posta/şifre girişi, veriler Supabase'de.
 * Tanımlı değilse (yerel geliştirme / sandbox) eski localStorage davranışı sürer.
 */

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSandboxMode } from "@/lib/sandbox";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** Bulut modu açık mı? (env tanımlı ve sandbox değil) */
export function isCloudMode(): boolean {
  return Boolean(URL && KEY) && !isSandboxMode();
}

/** Platform sahibi — tek "Süper Admin" (tüm hesaplar kendi projelerinin sahibidir, süper admin değildir) */
export const PLATFORM_OWNER_EMAIL = "fozanseyfi@gmail.com";

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (!URL || !KEY) throw new Error("Supabase yapılandırılmamış (NEXT_PUBLIC_SUPABASE_URL / ANON_KEY)");
  if (!client) client = createBrowserClient(URL, KEY);
  return client;
}
