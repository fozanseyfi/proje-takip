/**
 * Bulut oturumu: açılış (boot), çıkış ve bu cihazdaki bulut öncesi verinin aktarımı.
 */

import { useStore, type StoreState } from "@/lib/store";
import { getSupabase } from "./client";
import { backupGet, backupSet, backupDel } from "./local-backup";
import { pullAll, startSync, stopSync, flushNow, repairMissingIds, hasPendingChanges, COLLECTIONS, MAPS } from "./sync";

/** Bu cihazda en son hangi bulut kullanıcısının verisi önbellekte */
const CLOUD_USER_KEY = "ges-cloud-user";
/** Buluta geçmeden önceki yerel veri (dokunulmadan saklanır) */
export const PRE_CLOUD_KEY = "ges-store-pre-cloud";

export type BootResult =
  | { kind: "signed-out" }
  | { kind: "ready"; userId: string; email: string; localImport: { projectCount: number } | null };

/** Güvenlik kopyasını oku (IndexedDB; eski sürümlerden kalan localStorage kopyası da okunur) */
async function readBackup<T>(key: string): Promise<T | null> {
  try {
    const raw = (await backupGet(key)) ?? window.localStorage.getItem(key);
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
  if (!lastCloudUser && useStore.getState().projects.length > 0 && !(await backupGet(PRE_CLOUD_KEY).catch(() => undefined))) {
    const raw = window.localStorage.getItem("ges-store");
    // Kopya alınamazsa buluttan çekme YAPILMAZ — yerel veri ezilmesin
    if (raw) await backupSet(PRE_CLOUD_KEY, raw);
  }
  // Farklı bir kullanıcının önbelleği varsa önce temizle (veri sızmasın)
  if (lastCloudUser && lastCloudUser !== userId) clearLocalData();

  await pullAll(userId, email);
  lastPull = Date.now();
  window.localStorage.setItem(CLOUD_USER_KEY, userId);
  startSync();

  // Bulut öncesi yerel veri varsa (hesapta başka projeler olsa da) aktarım öner
  let localImport: { projectCount: number } | null = null;
  const pre = await readBackup<{ state?: Partial<StoreState> }>(PRE_CLOUD_KEY);
  const cloudIds = new Set(useStore.getState().projects.map((p) => p.id));
  const n = (pre?.state?.projects ?? []).filter((p) => !cloudIds.has(p.id)).length;
  if (n > 0) localImport = { projectCount: n };
  return { kind: "ready", userId, email, localImport };
}

/**
 * Bulut öncesi yerel veriyi hesaba EKLE (hesaptaki mevcut veri korunur).
 * Senkron açıkken store birleştirilir; senkron yalnızca yeni kayıtları yükler.
 */
export async function importPreCloudData(): Promise<number> {
  const pre = await readBackup<{ state?: Partial<StoreState> }>(PRE_CLOUD_KEY);
  const st = pre?.state;
  if (!st?.projects?.length) return 0;
  const cur = useStore.getState();
  const uid = cur.currentUserId;
  const ensureId = <T extends { id?: string }>(x: T): T => (x?.id ? x : { ...x, id: crypto.randomUUID() });
  const mergeById = <T extends { id?: string }>(a: T[], b: T[]): T[] => {
    const ids = new Set(a.map((x) => x.id));
    return [...a, ...b.filter(Boolean).map(ensureId).filter((x) => !ids.has(x.id))];
  };

  const localProjects = st.projects.map((p) => ({ ...p, createdBy: uid ?? p.createdBy }));
  const added = localProjects.filter((p) => !cur.projects.some((c) => c.id === p.id));
  const patch: Partial<StoreState> = { projects: [...cur.projects, ...added] };
  for (const k of COLLECTIONS) {
    let local = ((st as Record<string, unknown>)[k] ?? []) as { id?: string; ownerUserId?: string }[];
    // Personel / makine havuzu kullanıcıya bağlı — yeni hesaba devret
    if ((k === "personnelMaster" || k === "machinesMaster") && uid) local = local.map((x) => ({ ...x, ownerUserId: uid }));
    (patch as Record<string, unknown>)[k] = mergeById(cur[k] as { id?: string }[], local);
  }
  for (const k of MAPS) {
    const local = ((st as Record<string, unknown>)[k] ?? {}) as Record<string, unknown>;
    (patch as Record<string, unknown>)[k] = { ...local, ...(cur[k] as Record<string, unknown>) };
  }
  if (!cur.panelName && st.panelName) patch.panelName = st.panelName;
  if (!cur.customWbsTemplate && st.customWbsTemplate) patch.customWbsTemplate = st.customWbsTemplate;
  patch.currentProjectId = added[0]?.id ?? cur.currentProjectId;

  useStore.setState(patch);
  repairMissingIds();
  await flushNow();
  await backupDel(PRE_CLOUD_KEY).catch(() => {});
  window.localStorage.removeItem(PRE_CLOUD_KEY);
  return st.projects.length;
}

/** Aktarımı reddet — yerel kopya silinmez, yalnızca bir daha sorulmaz. */
export async function dismissPreCloudData() {
  const raw = (await backupGet(PRE_CLOUD_KEY).catch(() => undefined)) ?? window.localStorage.getItem(PRE_CLOUD_KEY);
  if (raw) await backupSet(`${PRE_CLOUD_KEY}-dismissed`, raw).catch(() => {});
  await backupDel(PRE_CLOUD_KEY).catch(() => {});
  window.localStorage.removeItem(PRE_CLOUD_KEY);
}

function clearLocalData() {
  stopSync();
  useStore.getState().resetAll();
  window.localStorage.removeItem(CLOUD_USER_KEY);
}

let lastPull = Date.now();

/**
 * Buluttan tazele (başka kullanıcıların değişiklikleri, yeni paylaşılan projeler).
 * Bekleyen yerel değişiklik varsa atlanır — önce onlar yazılmalı.
 */
export async function refreshFromCloud(minIntervalMs = 30_000): Promise<boolean> {
  if (Date.now() - lastPull < minIntervalMs || hasPendingChanges()) return false;
  const sb = getSupabase();
  const { data } = await sb.auth.getSession();
  const u = data.session?.user;
  if (!u) return false;
  lastPull = Date.now();
  stopSync();
  try {
    await pullAll(u.id, u.email ?? "");
  } finally {
    startSync();
  }
  return true;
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
