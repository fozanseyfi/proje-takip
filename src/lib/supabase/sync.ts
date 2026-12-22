/**
 * Zustand store ↔ Supabase senkronizasyonu.
 *
 * Ekranlar değişmeden çalışsın diye store tek kaynak olarak kalır:
 *   - pullAll():   giriş sonrası kullanıcının erişebildiği tüm veriyi çeker,
 *                  store'a yazar (localStorage yalnızca önbellek).
 *   - startSync(): store değişikliklerini izler; 800 ms sonra önceki anlık
 *                  görüntüyle karşılaştırıp yalnızca değişen / silinen kayıtları
 *                  Supabase'e yazar. Zustand değişmez (immutable) güncelleme
 *                  yaptığı için "değişti mi" = nesne referansı farklı mı.
 *   - Hata olursa anlık görüntü ilerletilmez; sonraki turda tekrar denenir.
 *
 * Fotoğraflar: günlük rapordaki "idb:" referansları yazmadan önce Storage'a
 * yüklenir ve "sb:{yol}" referansına çevrilir.
 */

import { create } from "zustand";
import { useStore, type StoreState } from "@/lib/store";
import type { Project, ProjectMember, User, DailyReport } from "@/lib/store/types";
import { getSupabase, PLATFORM_OWNER_EMAIL } from "./client";
import { isIdbPhotoUrl, resolvePhotoUrl } from "@/lib/data/photo-store";
import { useToast } from "@/components/ui/toast";

/** Supabase "records" tablosuna giden koleksiyonlar */
export const COLLECTIONS = [
  "wbs",
  "personnelMaster",
  "machinesMaster",
  "personnelAssignments",
  "machineAssignments",
  "personnelAttendance",
  "machineAttendance",
  "dailyReports",
  "procurement",
  "billing",
  "subcontractors",
  "paymentMilestones",
  "budgetCategories",
  "budgetActuals",
  "lookahead",
  "notifications",
  "invitations",
] as const satisfies readonly (keyof StoreState)[];
type CollectionKey = (typeof COLLECTIONS)[number];

/** Proje başına tek satır olarak saklanan haritalar ("project_maps") */
export const MAPS = [
  "planned",
  "realized",
  "baseline",
  "baselineSetAt",
  "personnelAttendanceLocks",
  "machineAttendanceLocks",
  "teslimAlma",
] as const satisfies readonly (keyof StoreState)[];
type MapKey = (typeof MAPS)[number];

type AnyItem = { id: string; projectId?: string };

// ─── Senkron durumu (header göstergesi için) ───
export type SyncStatus = "idle" | "saving" | "saved" | "error" | "offline";
export const useSyncStatus = create<{ status: SyncStatus; error?: string; lastSavedAt?: string }>(() => ({
  status: "idle",
}));
const setStatus = (status: SyncStatus, error?: string) =>
  useSyncStatus.setState({ status, error, ...(status === "saved" ? { lastSavedAt: new Date().toISOString() } : {}) });

// ─── Yardımcılar ───
const PAGE = 1000;

async function fetchAll<T>(table: string, select = "*"): Promise<T[]> {
  const sb = getSupabase();
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from(table).select(select).range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

function chunks<T>(arr: T[], n = 500): T[][] {
  const r: T[][] = [];
  for (let i = 0; i < arr.length; i += n) r.push(arr.slice(i, i + n));
  return r;
}

type Snapshot = Pick<StoreState, CollectionKey | MapKey | "projects" | "panelName" | "customWbsTemplate">;
function snapshotOf(s: StoreState): Snapshot {
  const snap = { projects: s.projects, panelName: s.panelName, customWbsTemplate: s.customWbsTemplate } as Snapshot;
  for (const k of COLLECTIONS) (snap as Record<string, unknown>)[k] = s[k];
  for (const k of MAPS) (snap as Record<string, unknown>)[k] = s[k];
  return snap;
}

// ════════════════════════════════════════════════════════════════════
// PULL
// ════════════════════════════════════════════════════════════════════
export interface PullResult {
  projectCount: number;
}

export async function pullAll(userId: string, email: string): Promise<PullResult> {
  const [projects, members, records, maps, profiles] = await Promise.all([
    fetchAll<{ id: string; data: Project }>("projects", "id,data"),
    fetchAll<{ project_id: string; user_id: string; role: string; created_at: string }>("project_members"),
    fetchAll<{ kind: string; data: AnyItem }>("records", "kind,data"),
    fetchAll<{ project_id: string; kind: string; data: unknown }>("project_maps", "project_id,kind,data"),
    fetchAll<{ id: string; email: string; full_name: string; data: Record<string, unknown>; created_at: string }>(
      "profiles"
    ),
  ]);

  const patch: Partial<StoreState> = {};
  patch.projects = projects.map((p) => p.data);
  for (const k of COLLECTIONS) (patch as Record<string, unknown>)[k] = [];
  for (const r of records) {
    const arr = (patch as Record<string, unknown[]>)[r.kind];
    if (arr) arr.push(r.data);
  }
  for (const k of MAPS) (patch as Record<string, unknown>)[k] = {};
  for (const m of maps) {
    const obj = (patch as Record<string, Record<string, unknown>>)[m.kind];
    if (obj) obj[m.project_id] = m.data;
  }

  // Değişmemiş kayıtların nesne kimliğini koru — açık formlar (ör. günlük rapor)
  // arka plan tazelemesinde sıfırlanmasın, gereksiz yeniden çizim olmasın.
  const current = useStore.getState();
  const keepSame = <T extends { id?: string }>(next: T[], prevArr: T[]): T[] => {
    const byId = new Map(prevArr.map((x) => [x.id, x]));
    let changed = next.length !== prevArr.length;
    const out = next.map((x) => {
      const old = byId.get(x.id);
      if (old && sameContent(old, x)) return old;
      changed = true;
      return x;
    });
    return changed ? out : prevArr;
  };
  patch.projects = keepSame(patch.projects, current.projects);
  for (const k of COLLECTIONS) {
    (patch as Record<string, unknown>)[k] = keepSame(
      (patch as Record<string, { id?: string }[]>)[k],
      current[k] as { id?: string }[]
    );
  }
  for (const k of MAPS) {
    const next = (patch as Record<string, Record<string, unknown>>)[k];
    const prevMap = current[k] as Record<string, unknown>;
    for (const pid of Object.keys(next)) if (sameContent(prevMap[pid], next[pid])) next[pid] = prevMap[pid];
    if (Object.keys(next).length === Object.keys(prevMap).length && Object.keys(next).every((pid) => next[pid] === prevMap[pid])) {
      (patch as Record<string, unknown>)[k] = prevMap;
    }
  }
  patch.members = members.map(
    (m): ProjectMember => ({
      id: `${m.project_id}:${m.user_id}`,
      projectId: m.project_id,
      userId: m.user_id,
      role: (m.role === "owner" ? "project_manager" : m.role) as ProjectMember["role"],
      invitedBy: m.user_id,
      invitedAt: m.created_at,
      acceptedAt: m.created_at,
      isOwner: m.role === "owner",
    })
  );
  // Süper Admin yalnızca platform sahibi. Diğer herkes kendi projelerinin sahibi,
  // davet edildiği projelerde ise davetteki rolüyle çalışır.
  const users: User[] = profiles.map((p) => ({
    id: p.id,
    email: p.email,
    fullName: p.full_name || p.email.split("@")[0],
    isSuperAdmin: p.email.toLowerCase() === PLATFORM_OWNER_EMAIL,
    createdAt: p.created_at,
  }));
  if (!users.some((u) => u.id === userId)) {
    users.push({
      id: userId,
      email,
      fullName: email.split("@")[0],
      isSuperAdmin: email.toLowerCase() === PLATFORM_OWNER_EMAIL,
      createdAt: new Date().toISOString(),
    });
  }
  patch.users = users;
  patch.currentUserId = userId;

  const me = profiles.find((p) => p.id === userId);
  if (me?.data) {
    if (typeof me.data.panelName === "string") patch.panelName = me.data.panelName;
    if (Array.isArray(me.data.customWbsTemplate)) {
      patch.customWbsTemplate = me.data.customWbsTemplate as StoreState["customWbsTemplate"];
    }
  }

  const cur = useStore.getState().currentProjectId;
  patch.currentProjectId = patch.projects.some((p) => p.id === cur) ? cur : (patch.projects[0]?.id ?? null);
  patch._seeded = true;

  useStore.setState(patch);
  return { projectCount: projects.length };
}

// ════════════════════════════════════════════════════════════════════
// PUSH
// ════════════════════════════════════════════════════════════════════
let prev: Snapshot | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let again = false;
let unsub: (() => void) | null = null;

/** Senkronu başlat. baseline=null → mevcut tüm yerel veri "yeni" sayılır ve yüklenir. */
export function startSync(opts: { uploadAll?: boolean } = {}) {
  stopSync();
  prev = opts.uploadAll ? emptySnapshot() : snapshotOf(useStore.getState());
  unsub = useStore.subscribe(() => schedule());
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", warnUnsaved);
    window.addEventListener("online", schedule);
  }
  if (opts.uploadAll) schedule(0);
}

export function stopSync() {
  unsub?.();
  unsub = null;
  if (timer) clearTimeout(timer);
  timer = null;
  prev = null;
  if (typeof window !== "undefined") {
    window.removeEventListener("beforeunload", warnUnsaved);
    window.removeEventListener("online", schedule);
  }
}

/** Bekleyen değişiklik var mı? (çıkış / sayfa kapatma öncesi) */
export function hasPendingChanges(): boolean {
  return timer != null || running || useSyncStatus.getState().status === "error";
}

/** Bekleyen değişiklikleri hemen yaz (çıkış öncesi). */
export async function flushNow(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  await flush();
}

function warnUnsaved(e: BeforeUnloadEvent) {
  if (hasPendingChanges()) {
    e.preventDefault();
    e.returnValue = "";
  }
}

function schedule(delay: number | Event = 800) {
  const ms = typeof delay === "number" ? delay : 0;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, ms);
}

function emptySnapshot(): Snapshot {
  const snap = { projects: [], panelName: "", customWbsTemplate: undefined } as unknown as Snapshot;
  for (const k of COLLECTIONS) (snap as Record<string, unknown>)[k] = [];
  for (const k of MAPS) (snap as Record<string, unknown>)[k] = {};
  return snap;
}

async function flush(): Promise<void> {
  if (!prev) return;
  if (running) {
    again = true;
    return;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setStatus("offline");
    return;
  }
  running = true;
  const base = prev;
  try {
    repairMissingIds();
    // Fotoğrafları önce Storage'a taşı (store'u günceller → yeni tur tetiklenir)
    const movedPhotos = await uploadPendingPhotos();
    const cur = snapshotOf(useStore.getState());
    const did = await pushDiff(base, cur);
    prev = cur;
    if (did || movedPhotos) setStatus("saved");
  } catch (err) {
    console.error("[sync]", err);
    setStatus("error", errorText(err));
    // prev ilerletilmez → bir sonraki değişiklikte / 15 sn sonra tekrar denenir
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, 15000);
  } finally {
    running = false;
    if (again) {
      again = false;
      schedule(0);
    }
  }
}

/** Referans farklı ama içerik aynı mı? (yeniden oluşturulmuş ama değişmemiş kayıt) */
function sameContent(x: unknown, y: unknown): boolean {
  if (x === y) return true;
  if (x == null || y == null) return false;
  try {
    return JSON.stringify(x) === JSON.stringify(y);
  } catch {
    return false;
  }
}

/**
 * Yazma yetkisi olmayan projeler: görüntüleyici olunan davetli projeler.
 * Bunlardaki yerel değişiklikler buluta gönderilmez; kullanıcı uyarılır ve
 * veri buluttan tazelenerek geri alınır.
 */
function readOnlyScope() {
  const s = useStore.getState();
  const me = s.currentUserId;
  const readOnly = new Set<string>();
  const owned = new Set<string>();
  for (const m of s.members) {
    if (m.userId !== me) continue;
    if (m.isOwner) owned.add(m.projectId);
    else if (m.role === "viewer") readOnly.add(m.projectId);
  }
  return { readOnly, owned };
}

let readOnlyWarnedAt = 0;
function warnReadOnly() {
  if (Date.now() - readOnlyWarnedAt > 5000) {
    readOnlyWarnedAt = Date.now();
    useToast.getState().push("Bu işlem için yetkiniz yok (görüntüleme yetkisi) — değişiklik kaydedilmedi.", "warning", 5000);
  }
  // Yerel değişikliği geri al: buluttaki hâli yeniden yükle
  setTimeout(() => {
    void import("./session").then((m) => m.refreshFromCloud(0)).catch(() => {});
  }, 1500);
}

async function pushDiff(a: Snapshot, b: Snapshot): Promise<boolean> {
  const sb = getSupabase();
  const { readOnly, owned } = readOnlyScope();
  let blocked = 0;
  let did = false;
  const mark = () => {
    if (!did) setStatus("saving");
    did = true;
  };

  // 1) Projeler (önce — diğer kayıtların yabancı anahtarı)
  if (a.projects !== b.projects) {
    const before = new Map(a.projects.map((p) => [p.id, p]));
    const changed = b.projects.filter((p) => !sameContent(before.get(p.id), p));
    const upserts = changed.filter((p) => !readOnly.has(p.id));
    blocked += changed.length - upserts.length;
    if (upserts.length) {
      mark();
      for (const c of chunks(upserts)) {
        const { error } = await sb.from("projects").upsert(c.map((p) => ({ id: p.id, data: p })));
        if (error) throw error;
      }
    }
  }

  // 2) Koleksiyonlar + haritalar (paralel)
  const jobs: Promise<void>[] = [];
  const projectIds = new Set(b.projects.map((p) => p.id));
  for (const k of COLLECTIONS) {
    const A = a[k] as AnyItem[];
    const B = b[k] as AnyItem[];
    if (A === B) continue;
    const before = new Map(A.map((x) => [x.id, x]));
    const ids = new Set(B.map((x) => x.id));
    // Silinmiş bir projeye ait "yetim" kayıtlar yazılamaz (yabancı anahtar) — atla
    const changed = B.filter(
      (x) => before.get(x.id) !== x && !sameContent(before.get(x.id), x) && (!x.projectId || projectIds.has(x.projectId))
    );
    const upserts = changed.filter((x) => !x.projectId || !readOnly.has(x.projectId));
    const removed = A.filter((x) => !ids.has(x.id));
    const deletes = removed.filter((x) => !x.projectId || !readOnly.has(x.projectId)).map((x) => x.id);
    blocked += changed.length - upserts.length + removed.length - deletes.length;
    if (upserts.length) {
      mark();
      for (const c of chunks(upserts)) {
        jobs.push(
          (async () => {
            const { error } = await sb
              .from("records")
              .upsert(c.map((x) => ({ kind: k, id: x.id, project_id: x.projectId ?? null, data: x })));
            if (error) throw error;
          })()
        );
      }
    }
    if (deletes.length) {
      mark();
      for (const c of chunks(deletes, 200)) {
        jobs.push(
          (async () => {
            const { error } = await sb.from("records").delete().eq("kind", k).in("id", c);
            if (error) throw error;
          })()
        );
      }
    }
  }
  for (const k of MAPS) {
    const A = a[k] as Record<string, unknown>;
    const B = b[k] as Record<string, unknown>;
    if (A === B) continue;
    const rows = Object.keys(B)
      .filter((pid) => !sameContent(A[pid], B[pid]) && projectIds.has(pid))
      .filter((pid) => (readOnly.has(pid) ? (blocked++, false) : true))
      .map((pid) => ({ project_id: pid, kind: k, data: B[pid] }));
    if (rows.length) {
      mark();
      jobs.push(
        (async () => {
          const { error } = await sb.from("project_maps").upsert(rows);
          if (error) throw error;
        })()
      );
    }
  }

  // 3) Kullanıcı tercihleri → profil
  if (a.panelName !== b.panelName || !sameContent(a.customWbsTemplate ?? null, b.customWbsTemplate ?? null)) {
    const uid = useStore.getState().currentUserId;
    if (uid) {
      mark();
      jobs.push(
        (async () => {
          const { error } = await sb
            .from("profiles")
            .update({ data: { panelName: b.panelName, customWbsTemplate: b.customWbsTemplate ?? null } })
            .eq("id", uid);
          if (error) throw error;
        })()
      );
    }
  }

  const results = await Promise.allSettled(jobs);
  const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  if (failed) throw failed.reason;

  // 4) Silinen projeler (en son — cascade ile kayıtları da gider)
  if (a.projects !== b.projects) {
    const ids = new Set(b.projects.map((p) => p.id));
    const removedProjects = a.projects.filter((p) => !ids.has(p.id));
    // Yalnızca sahibi proje silebilir; davetli projeyi silmek "ayrılmak" değildir
    // (üyelik kaydı olmayan = yeni oluşturulmuş, henüz buluttan dönmemiş proje → sahibi biziz)
    const memberOf = new Set(useStore.getState().members.map((m) => m.projectId));
    const deletes = removedProjects.filter((p) => owned.has(p.id) || !memberOf.has(p.id)).map((p) => p.id);
    blocked += removedProjects.length - deletes.length;
    if (deletes.length) {
      mark();
      const { error } = await sb.from("projects").delete().in("id", deletes);
      if (error) throw error;
    }
  }
  if (blocked > 0) warnReadOnly();
  return did;
}

/** Supabase hataları (PostgrestError) Error örneği değildir — okunur metne çevir */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

/**
 * Eski bir hata nedeniyle kimliksiz (id: undefined) kaydedilmiş kayıtlara kimlik ata.
 * Kimliksiz kayıt veritabanına yazılamaz (birincil anahtar).
 */
export function repairMissingIds(): boolean {
  const s = useStore.getState();
  const patch: Record<string, AnyItem[]> = {};
  for (const k of COLLECTIONS) {
    const arr = s[k] as AnyItem[];
    if (arr.some((x) => !x?.id)) {
      patch[k] = arr.filter(Boolean).map((x) => (x.id ? x : { ...x, id: crypto.randomUUID() }));
    }
  }
  if (Object.keys(patch).length === 0) return false;
  useStore.setState(patch as Partial<StoreState>);
  return true;
}

// ─── Fotoğraflar: idb: → Storage ───
/** Bu cihazda dosyası bulunmayan (başka cihazda çekilmiş / silinmiş) idb fotoğrafları — tekrar denenmez */
const missingPhotos = new Set<string>();

async function uploadPendingPhotos(): Promise<boolean> {
  const reports = useStore.getState().dailyReports;
  const pending = reports.filter((r) => r.photos?.some((p) => isIdbPhotoUrl(p.url) && !missingPhotos.has(p.url)));
  if (pending.length === 0) return false;
  const sb = getSupabase();
  const replaced = new Map<string, DailyReport>();
  for (const r of pending) {
    let changed = false;
    const photos = await Promise.all(
      r.photos.map(async (p) => {
        if (!isIdbPhotoUrl(p.url) || missingPhotos.has(p.url)) return p;
        const dataUrl = await resolvePhotoUrl(p.url);
        if (!dataUrl) {
          missingPhotos.add(p.url);
          return p;
        }
        const blob = await (await fetch(dataUrl)).blob();
        const path = `${r.projectId}/${p.url.slice(4)}.jpg`;
        const { error } = await sb.storage.from("photos").upload(path, blob, { upsert: true, contentType: blob.type || "image/jpeg" });
        if (error) throw error;
        changed = true;
        return { ...p, url: `sb:${path}` };
      })
    );
    // Yalnızca gerçekten yüklenen fotoğraf varsa raporu güncelle — aksi halde
    // her turda yeni nesne → yeni senkron turu → sonsuz "Kaydediliyor" döngüsü
    if (changed) replaced.set(r.id, { ...r, photos });
  }
  if (replaced.size === 0) return false;
  useStore.setState((s) => ({ dailyReports: s.dailyReports.map((r) => replaced.get(r.id) ?? r) }));
  return true;
}
