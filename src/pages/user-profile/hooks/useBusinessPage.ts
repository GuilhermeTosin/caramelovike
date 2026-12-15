import { useEffect, useState } from "react";
import { getProfileBusinessPage, PROFILE_BUSINESS_PAGE_SIZE } from "@/services/businesses";
import type { BusinessFrontend } from "@/types/database";

export function useBusinessPage(enabled: boolean, ownerId?: string) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<BusinessFrontend[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    setItems([]);
    setTotal(0);
    setPage(1);
    setSearch("");
  }, [ownerId]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      void getProfileBusinessPage({ ownerId, page, search }).then(result => {
        if (!active) return;
        const last = Math.max(1, Math.ceil(result.total / PROFILE_BUSINESS_PAGE_SIZE));
        setTotal(result.total);
        if (page > last) { setPage(last); return; }
        setItems(result.items);
      }).catch(() => {
        if (active) setError("Não foi possível carregar os negócios.");
      }).finally(() => { if (active) setLoading(false); });
    }, search ? 300 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [enabled, ownerId, page, search, revision]);
  return {
    items, total, page, search, loading, error,
    totalPages: Math.max(1, Math.ceil(total / PROFILE_BUSINESS_PAGE_SIZE)),
    setPage,
    setSearch: (value: string) => { setSearch(value); setPage(1); },
    refresh: () => setRevision(value => value + 1),
  };
}
