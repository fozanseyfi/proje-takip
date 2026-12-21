"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { CloudAuthCard } from "@/components/auth/cloud-auth-card";
import { isCloudMode } from "@/lib/supabase/client";

/** Hesap oluşturma (bulut modu). Yerel modda kayıt yok → girişe yönlendirir. */
export default function RegisterPage() {
  const router = useRouter();
  const cloud = isCloudMode();
  useEffect(() => {
    if (!cloud) router.replace("/login");
  }, [cloud, router]);
  if (!cloud) return null;
  return (
    <div className="w-full max-w-md">
      <CloudAuthCard initialMode="register" />
    </div>
  );
}
