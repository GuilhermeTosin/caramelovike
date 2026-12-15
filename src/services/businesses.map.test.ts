import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPublicSearchPageRequest } from "@/lib/search/publicSearchPage";

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));

vi.mock("@/lib/supabase", () => ({ supabase: { rpc, from } }));

import { BUSINESS_MAP_PAGE_SIZE, getBusinessMapMarkerPage } from "./businesses";

describe("business map pages", () => {
  beforeEach(() => vi.resetAllMocks());

  it("loads only the requested page and preserves search order", async () => {
    rpc.mockResolvedValue({ data: [
      { business_id: "b", total_count: 160 },
      { business_id: "a", total_count: 160 },
    ], error: null });
    const query = {
      select: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(),
      in: vi.fn().mockResolvedValue({ data: [
        { id: "a", name: "A", slug: "a" },
        { id: "b", name: "B", slug: "b" },
      ], error: null }),
    };
    from.mockReturnValue(query);
    const request = buildPublicSearchPageRequest(new URLSearchParams("cidade=Lisboa"));
    const result = await getBusinessMapMarkerPage(request, 2);

    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("search_public_businesses", expect.objectContaining({
      p_limit: BUSINESS_MAP_PAGE_SIZE, p_offset: BUSINESS_MAP_PAGE_SIZE, p_city: "Lisboa",
    }));
    expect(query.in).toHaveBeenCalledWith("id", ["b", "a"]);
    expect(result.markers.map((marker) => marker.id)).toEqual(["b", "a"]);
    expect(result.totalCount).toBe(160);
  });

  it("does not fetch business details when no results match", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const request = buildPublicSearchPageRequest(new URLSearchParams());
    await expect(getBusinessMapMarkerPage(request, 1)).resolves.toEqual({ markers: [], totalCount: 0 });
    expect(from).not.toHaveBeenCalled();
  });
});
