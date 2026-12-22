/**
 * Davet e-postası gönderimi (sunucu).
 *
 * POST /api/invite  { invitationId }   Authorization: Bearer <kullanıcı oturum token'ı>
 *
 * 1. Çağıranın oturumuyla davet kaydını okur (RLS: yalnızca proje üyesi görür) ve
 *    çağıranın projede yönetici (owner / project_manager) olduğunu doğrular.
 * 2. Davet edilen e-posta henüz kayıtlı değilse Supabase "Invite user" e-postası,
 *    kayıtlıysa tek tıkla giriş (magic link) e-postası gönderir. İki bağlantı da
 *    /invite/{token} sayfasına oturum açık olarak döner.
 * E-postalar Supabase'in SMTP ayarıyla (Gmail) gider.
 */

import { createClient } from "@supabase/supabase-js";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

/** Bağlantının döneceği adres — yalnızca bilinen alan adlarına izin ver */
function appOrigin(req: Request): string {
  const origin = req.headers.get("origin") ?? "";
  const ok =
    /^https:\/\/pm\.fozanseyfi\.com$/.test(origin) ||
    /^https:\/\/proje-takip[a-z0-9-]*\.vercel\.app$/.test(origin) ||
    /^http:\/\/localhost:\d+$/.test(origin);
  return ok ? origin : "https://pm.fozanseyfi.com";
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

export async function POST(req: Request) {
  if (!SERVICE) return json({ error: "Sunucuda SUPABASE_SERVICE_ROLE_KEY tanımlı değil" }, 500);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Oturum gerekli" }, 401);

  let invitationId = "";
  try {
    invitationId = String(((await req.json()) as { invitationId?: string }).invitationId ?? "");
  } catch {
    /* boş gövde */
  }
  if (!invitationId) return json({ error: "invitationId gerekli" }, 400);

  // Çağıranın yetkisiyle (RLS) oku
  const asUser = createClient(URL, ANON, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: me, error: meErr } = await asUser.auth.getUser(token);
  if (meErr || !me.user) return json({ error: "Oturum geçersiz" }, 401);

  const { data: rec, error: recErr } = await asUser
    .from("records")
    .select("project_id,data")
    .eq("kind", "invitations")
    .eq("id", invitationId)
    .maybeSingle();
  if (recErr) return json({ error: recErr.message }, 400);
  if (!rec) return json({ error: "Davet bulunamadı (henüz kaydedilmemiş olabilir)" }, 404);

  const { data: membership } = await asUser
    .from("project_members")
    .select("role")
    .eq("project_id", rec.project_id)
    .eq("user_id", me.user.id)
    .maybeSingle();
  if (!membership || !["owner", "project_manager"].includes(membership.role)) {
    return json({ error: "Davet göndermek için proje yöneticisi olmalısınız" }, 403);
  }

  const inv = rec.data as { email: string; token: string; role: string };
  const email = String(inv.email ?? "").trim().toLowerCase();
  if (!email || !inv.token) return json({ error: "Davet kaydı eksik" }, 400);
  const redirectTo = `${appOrigin(req)}/invite/${inv.token}`;

  const admin = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

  // 1) Yeni kullanıcı → davet e-postası
  const { error: invErr } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo,
    data: { invited_to_project: rec.project_id },
  });
  if (!invErr) return json({ ok: true, kind: "invite" });

  // 2) Zaten kayıtlı → tek tıkla giriş bağlantısı
  const already = /already|registered|exists/i.test(invErr.message);
  if (!already) return json({ error: invErr.message }, 400);

  const anon = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false, flowType: "implicit" } });
  const { error: otpErr } = await anon.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: redirectTo, shouldCreateUser: false },
  });
  if (otpErr) return json({ error: otpErr.message }, 400);
  return json({ ok: true, kind: "magiclink" });
}
