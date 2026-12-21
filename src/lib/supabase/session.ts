/**
 * Bulut oturumu: açılış (boot), çıkış ve bu cihazdaki bulut öncesi verinin aktarımı.
 */

import { useStore, type StoreState } from "@/lib/store";
import { getSupabase } from "./client";
import { pullAll, startSync, stopSync, flushNow, repairMissingIds, COLLECTIONS, MAPS } from "./sync";

/** Bu cihazda en son hangi bulut kullanıcısının verisi önbellekte */
const CLOUD_USER_KEY = "ges-cloud-user";
/** Buluta geçmeden önceki yerel veri (dokunulmadan saklanır) */
export const PRE_CLOUD_KEY = "ges-store-pre-cloud";

export type BootResult =
  | { kind: "signed-out" }
  | { kind: "ready"; userId: string; email: string; localImport: { projectCount: number } | null };

function readLocal<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Oturum varsa: (gerekirse) bulut öncesi yerel veriyi yedekler, buluttan çeker,
 * senkronu başlatır. Bulut boş ve cihazda eski yerel veri varsa aktarım önerir.
 */
export async function bootCloud(): Promise<BootResult> {
  const sb = getSupabase();
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (!session?.user) return { kind: "signed-out" };
  const userId = session.user.id;
  const email = session.user.email ?? "";

  // Bu cihaz daha önce hiç buluta bağlanmadıysa yereldeki veri bulut öncesine aittir
  const lastCloudUser = window.localStorage.getItem(CLOUD_USER_KEY);
  if (!lastCloudUser && useStore.getState().projects.length > 0 && !window.localStorage.getItem(PRE_CLOUD_KEY)) {
    const raw = window.localStorage.getItem("ges-store");
    if (raw) window.localStorage.setItem(PRE_CLOUD_KEY, raw);
  }
  // Farklı bir kullanıcının önbelleği varsa önce temizle (veri sızmasın)
  if (lastCloudUser && lastCloudUser !== userId) clearLocalData();

  const { projectCount } = await pullAll(userId, email);
  window.localStorage.setItem(CLOUD_USER_KEY, userId);
  startSync();

  let localImport: { projectCount: number } | null = null;
  if (projectCount === 0) {
    const pre = readLocal<{ state?: Partial<StoreState> }>(PRE_CLOUD_KEY);
    const n = pre?.state?.projects?.length ?? 0;
    if (n > 0) localImport = { projectCount: n };
  }
  return { kind: "ready", userId, email, localImport };
}

/** Bulut öncesi yerel veriyi hesaba yükle. */
export async function importPreCloudData(): Promise<number> {
  const pre = readLocal<{ state?: Partial<StoreState> }>(PRE_CLOUD_KEY);
  const st = pre?.state;
  if (!st?.projects?.length) return 0;
  const uid = useStore.getState().currentUserId;
  const patch: Partial<StoreState> = { projects: st.projects.map((p) => ({ ...p, createdBy: uid ?? p.createdBy })) };
  for (const k of COLLECTIONS) (patch as Record<string, unknown>)[k] = (st as Record<string, unknown>)[k] ?? [];
  for (const k of MAPS) (patch as Record<string, unknown>)[k] = (st as Record<string, unknown>)[k] ?? {};
  // Personel / makine havuzu kullanıcıya bağlı — yeni hesaba devret
  patch.personnelMaster = (patch.personnelMaster ?? []).map((p) => ({ ...p, ownerUserId: uid ?? p.ownerUserId }));
  patch.machinesMaster = (patch.machinesMaster ?? []).map((m) => ({ ...m, ownerUserId: uid ?? m.ownerUserId }));
  if (st.panelName) patch.panelName = st.panelName;
  if (st.customWbsTemplate) patch.customWbsTemplate = st.customWbsTemplate;
  patch.currentProjectId = st.currentProjectId ?? st.projects[0].id;

  stopSync();
  useStore.setState(patch);
  repairMissingIds();
  startSync({ uploadAll: true });
  await flushNow();
  window.localStorage.removeItem(PRE_CLOUD_KEY);
  return st.projects.length;
}

/** Aktarımı reddet — yerel kopya silinmez, yalnızca bir daha sorulmaz. */
export function dismissPreCloudData() {
  const raw = window.localStorage.getItem(PRE_CLOUD_KEY);
  if (raw) window.localStorage.setItem(`${PRE_CLOUD_KEY}-dismissed`, raw);
  window.localStorage.removeItem(PRE_CLOUD_KEY);
}

function clearLocalData() {
  stopSync();
  useStore.getState().resetAll();
  window.localStorage.removeItem(CLOUD_USER_KEY);
}

/** Çıkış: bekleyen değişiklikleri yaz, oturumu kapat, cihazdaki önbelleği temizle. */
export async function signOutCloud(): Promise<void> {
  try {
    await flushNow();
  } catch {
    /* yazılamayan değişiklik varsa yine de çık */
  }
  await getSupabase().auth.signOut();
  clearLocalData();
}
