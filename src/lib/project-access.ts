"use client";

/**
 * Kullanıcının bir projedeki konumu: kendi projesi mi, davetli mi, rolü ne?
 *
 * Bulut modunda üyelikler Supabase'den gelir (project_members). Yerel modda
 * üyelik kaydı olmadığından her proje "kendi projesi" sayılır.
 */

import { useMemo } from "react";
import { useStore } from "@/lib/store";
import type { Role } from "@/lib/store/types";
import { isCloudMode } from "@/lib/supabase/client";

export interface ProjectAccess {
  /** Projeyi bu kullanıcı oluşturdu */
  isOwner: boolean;
  /** Başkasının projesi — davetle katılınmış */
  isShared: boolean;
  /** Davetli projelerdeki rol (sahip için project_manager) */
  role: Role;
  /** Üyeleri / davetleri yönetebilir (sahip veya proje yöneticisi) */
  canManage: boolean;
  /** Veri girebilir (görüntüleyici değil) */
  canEdit: boolean;
  /** Proje sahibinin adı (davetli projelerde) */
  ownerName?: string;
}

export const ROLE_LABEL: Record<Role, string> = {
  super_admin: "Süper Admin",
  project_manager: "Proje Yöneticisi",
  field_engineer: "Saha Mühendisi",
  viewer: "Görüntüleyici",
};

const OWN: ProjectAccess = { isOwner: true, isShared: false, role: "project_manager", canManage: true, canEdit: true };

/** Tüm projeler için erişim haritası */
export function useProjectAccessMap(): Map<string, ProjectAccess> {
  const members = useStore((s) => s.members);
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.currentUserId);
  const projects = useStore((s) => s.projects);
  return useMemo(() => {
    const map = new Map<string, ProjectAccess>();
    const cloud = isCloudMode();
    for (const p of projects) {
      if (!cloud) {
        map.set(p.id, OWN);
        continue;
      }
      const mine = members.find((m) => m.projectId === p.id && m.userId === me);
      const owner = members.find((m) => m.projectId === p.id && m.isOwner);
      if (!mine || mine.isOwner) {
        map.set(p.id, OWN);
        continue;
      }
      const ownerName = owner ? users.find((u) => u.id === owner.userId)?.fullName : undefined;
      map.set(p.id, {
        isOwner: false,
        isShared: true,
        role: mine.role,
        canManage: mine.role === "project_manager",
        canEdit: mine.role !== "viewer",
        ownerName,
      });
    }
    return map;
  }, [members, users, me, projects]);
}

export function useProjectAccess(projectId: string | null | undefined): ProjectAccess {
  const map = useProjectAccessMap();
  return (projectId && map.get(projectId)) || OWN;
}
