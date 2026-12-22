"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useStore } from "@/lib/store";
import { isSandboxMode } from "@/lib/sandbox";
import { isCloudMode, getSupabase } from "@/lib/supabase/client";
import { bootCloud, importPreCloudData, dismissPreCloudData, refreshFromCloud } from "@/lib/supabase/session";
import { stopSync, errorText } from "@/lib/supabase/sync";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

/**
 * Uygulama açılışı.
 *
 * Bulut modu (Supabase env tanımlı): oturum yoksa /login'e yönlendirir; varsa
 * veriyi buluttan çeker ve senkronu başlatır. Bu cihazda bulut öncesine ait
 * yerel veri varsa hesaba aktarmayı önerir.
 *
 * Yerel mod: Zustand persist (localStorage) hydrate olur, boşsa seed eklenir.
 * Sandbox modunda seed YOKTUR — kullanıcı kendi yedeğini Veri Yedeği ile yükler.
 */
export function SeedProvider({ children }: { children: React.ReactNode }) {
  return isCloudMode() ? <CloudGate>{children}</CloudGate> : <LocalGate>{children}</LocalGate>;
}

function Loading({ text = "YÜKLENİYOR..." }: { text?: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-text3 text-sm font-mono tracking-wider animate-pulse">{text}</div>
    </div>
  );
}

// ─── Bulut ───
function CloudGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [importOffer, setImportOffer] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      // persist hydrate bitsin (önbellekteki yerel veri okunabilsin)
      if (!useStore.persist.hasHydrated()) {
        await new Promise<void>((res) => {
          const un = useStore.persist.onFinishHydration(() => {
            un();
            res();
          });
        });
      }
      try {
        const r = await bootCloud();
        if (cancelled) return;
        if (r.kind === "signed-out") {
          router.replace("/login");
          return;
        }
        if (r.localImport) setImportOffer(r.localImport.projectCount);
        setState("ready");
      } catch (e) {
        if (cancelled) return;
        console.error(e);
        setError(errorText(e));
        setState("error");
      }
    };
    void run();

    // Sekmeye dönülünce buluttan tazele (yeni paylaşılan projeler, ekip değişiklikleri)
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshFromCloud().catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    // Ekip arkadaşlarının değişiklikleri için 2 dakikada bir tazele (sekme açıkken)
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshFromCloud(110_000).catch(() => {});
    }, 120_000);

    const { data: sub } = getSupabase().auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        stopSync();
        router.replace("/login");
      }
    });
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
      sub.subscription.unsubscribe();
    };
  }, [router]);

  if (state === "loading") return <Loading text="VERİLER YÜKLENİYOR..." />;
  if (state === "error") {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-3">
          <div className="text-lg font-bold text-text">Veriler yüklenemedi</div>
          <p className="text-sm text-text2">{error}</p>
          <Button variant="accent" onClick={() => window.location.reload()}>
            Tekrar dene
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      {children}
      <Dialog open={importOffer != null} onClose={() => setImportOffer(null)} title="Bu cihazdaki verileri hesabınıza aktaralım mı?">
        <p className="text-sm text-text2 leading-relaxed">
          Bu cihazda, bulut sistemine geçmeden önce oluşturulmuş <strong>{importOffer} proje</strong> ve bunlara ait
          tüm veriler (WBS, plan, gerçekleşme, puantaj, günlük raporlar, fotoğraflar…) bulunuyor. Aktarırsanız bu veriler
          hesabınıza yüklenir ve her cihazdan erişebilirsiniz.
        </p>
        <p className="text-xs text-text3 mt-3">
          Aktarmazsanız yerel kopya silinmez; yalnızca bu soru bir daha sorulmaz.
        </p>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={importing}
            onClick={() => {
              dismissPreCloudData();
              setImportOffer(null);
            }}
          >
            Aktarma
          </Button>
          <Button
            variant="accent"
            disabled={importing}
            onClick={async () => {
              setImporting(true);
              try {
                await importPreCloudData();
                setImportOffer(null);
              } catch (e) {
                alert(`Aktarım sırasında hata: ${errorText(e)}`);
              } finally {
                setImporting(false);
              }
            }}
          >
            {importing ? "Aktarılıyor..." : "Hesabıma aktar"}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

// ─── Yerel (eski davranış) ───
function LocalGate({ children }: { children: React.ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const router = useRouter();
  const currentUserId = useStore((s) => s.currentUserId);

  // Oturum kapatıldıysa (currentUserId=null) uygulama sayfalarına erişimi engelle
  // ve giriş ekranına döndür. Sandbox modunda oturum kavramı yok — atla.
  useEffect(() => {
    if (hydrated && !isSandboxMode() && currentUserId === null) {
      router.replace("/login");
    }
  }, [hydrated, currentUserId, router]);

  useEffect(() => {
    const sandbox = isSandboxMode();

    const unsub = useStore.persist.onFinishHydration(() => {
      if (!sandbox) useStore.getState().seedIfEmpty();
      setHydrated(true);
    });

    if (useStore.persist.hasHydrated()) {
      if (!sandbox) useStore.getState().seedIfEmpty();
      setHydrated(true);
    }

    return () => unsub();
  }, []);

  if (!hydrated) return <Loading />;
  return <>{children}</>;
}
