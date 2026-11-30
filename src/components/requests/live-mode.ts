"use client";

import type { BillRequest } from "@/lib/types";
import { useAuthStore } from "@/store/auth-store";

/** True when a real (Supabase) account is signed in. Demo sessions keep using the fictional stores. */
export function useIsLive() {
  return useAuthStore((s) => s.session?.source === "supabase");
}

/** Real requests loaded from Supabase. Older persisted demo data may lack `isDemo`, so compare with false. */
export const isLiveRequest = (r: Pick<BillRequest, "isDemo">) => r.isDemo === false;
