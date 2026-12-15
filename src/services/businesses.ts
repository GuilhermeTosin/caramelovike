import { supabase } from "@/lib/supabase";
import type { Business, BusinessFrontend, BusinessMapMarker, CommunityEvent, Review } from "@/types/database";
import { getFollowLinksBusinessIds } from "@/services/searchPreferences";
import { getCanonicalCitySlug, getCityDisplayName } from "@/lib/locationDisplay";
import { getSimilarBusinesses } from "@/lib/businessSimilar";
import type { PublicSearchPageRequest } from "@/lib/search/publicSearchPage";
import { fetchInFilterBatches } from "@/lib/supabaseBatches";

const PUBLIC_EVENT_SELECT = "id,business_id,title,description,date,location,is_free,price,flyer_url,ticket_url,status,created_at,updated_at";
const PUBLIC_BUSINESS_SELECT = [
  "id", "name", "slug", "category_id", "primary_activity", "primary_activity_custom",
  "description", "hero_image", "logo_url", "street", "city", "city_slug", "location_id", "state",
  "country", "country_code", "state_code", "postal_code", "lat", "lng", "attendance_type", "services",
  "service_items", "keywords", "menu", "is_vegan_friendly", "is_vegetarian_friendly", "is_gluten_free_friendly",
  "average_rating", "owner_verified", "owner_verified_until", "moderation_status", "created_at", "updated_at",
].join(",");
const PUBLIC_BUSINESS_DETAIL_SELECT = [
  "id", "name", "slug", "category_id", "primary_activity", "primary_activity_custom",
  "description", "hero_image", "logo_url", "street", "city", "city_slug", "location_id", "state",
  "country", "country_code", "state_code", "postal_code", "lat", "lng", "attendance_type", "services",
  "service_items", "keywords", "menu", "menu_pdf_url", "is_brazilian_owned", "serves_portuguese",
  "is_vegan_friendly", "is_vegetarian_friendly", "is_gluten_free_friendly", "photos", "phone", "email",
  "website", "instagram", "facebook", "whatsapp", "reviews", "average_rating", "owner_verified",
  "owner_verified_until", "moderation_status", "opening_hours", "promotions", "events", "created_at", "updated_at",
].join(",");
const PUBLIC_REVIEW_SELECT = "id,business_id,user_id,user_name,rating,comment,created_at";
const PUBLIC_MAP_BUSINESS_SELECT = "id,name,slug,category_id,street,city,city_slug,country_code,state_code,lat,lng,attendance_type";
const LOCATION_NAME_CACHE_TTL_MS = 60 * 60 * 1000;
const LOCATION_QUERY_BATCH_SIZE = 75;
const locationNameCache = new Map<string, { value: string | null; expiresAt: number }>();
const pendingLocationNameRequests = new Map<string, Promise<string | null>>();

export const BUSINESS_CATEGORY_OPTIONS = [
  { id: "food", label: "Restaurantes e Alimentação" },
  { id: "auto", label: "Serviços Automotivos" },
  { id: "health_beauty", label: "Saúde & Beleza" },
  { id: "construction", label: "Construção & Reformas" },
  { id: "legal_consulting", label: "Advocacia & Consultoria" },
  { id: "accounting_finance", label: "Contabilidade & Finanças" },
  { id: "education", label: "Educação & Idiomas" },
  { id: "retail", label: "Comércio & Varejo" },
  { id: "transport_moving", label: "Transporte & Mudança" },
  { id: "pets", label: "Serviços para Pets" },
  { id: "child_elder_care", label: "Cuidados Infantis e de Idosos" },
  { id: "cleaning", label: "Diaristas" },
  { id: "real_estate", label: "Imobiliária" },
  { id: "tourism", label: "Turismo & Viagens" },
  { id: "artists", label: "Artistas" },
  { id: "other", label: "Outros" },
] as const;

const CATEGORY_LABEL_BY_ID: Record<string, string> = {
  food: "Restaurantes e Alimentação",
  auto: "Serviços Automotivos",
  health_beauty: "Saúde & Beleza",
  construction: "Construção & Reformas",
  legal_consulting: "Advocacia & Consultoria",
  accounting_finance: "Contabilidade & Finanças",
  education: "Educação & Idiomas",
  retail: "Comércio & Varejo",
  transport_moving: "Transporte & Mudança",
  pets: "Serviços para Pets",
  child_elder_care: "Cuidados Infantis e de Idosos",
  cleaning: "Diaristas",
  real_estate: "Imobiliária",
  tourism: "Turismo & Viagens",
  artists: "Artistas",
  other: "Outros",
};

export const BUSINESS_CATEGORIES = BUSINESS_CATEGORY_OPTIONS.map(
  (c) => CATEGORY_LABEL_BY_ID[c.id] || c.label
) as readonly string[];

const CATEGORY_INPUT_ALIASES_BY_ID: Record<string, string[]> = {
  food: [
    "alimentacao",
    "restaurantes",
    "restaurantes e alimentacao",
    "alimentacao (restaurantes, padarias, cafes)",
    "padarias",
    "cafes",
  ],
  auto: ["automotivo", "servicos automotivos"],
  health_beauty: ["saude & beleza", "saude e beleza"],
  construction: ["construcao", "construcao & reformas"],
  legal_consulting: [
    "advocacia",
    "advocacia & consultoria",
    "advocacia & traducoes",
    "juridico",
    "traducao",
    "traducoes",
    "imigracao",
    "visto",
  ],
  accounting_finance: ["contabilidade", "contabilidade & financas", "financas"],
  education: ["educacao", "educacao & idiomas"],
  retail: ["comercio", "comercio & varejo"],
  transport_moving: ["transporte", "transporte & mudanca", "transporte & mudancas", "mudanca", "mudancas"],
  pets: ["servicos para pets", "pets", "pet"],
  child_elder_care: ["cuidados infantis e de idosos", "babas & acompanhantes", "baba", "cuidadora", "cuidador"],
  cleaning: ["diaristas", "limpeza", "faxina"],
  real_estate: ["imobiliaria"],
  tourism: ["turismo", "turismo & viagens", "viagens"],
  artists: ["artistas", "arte", "musica"],
  other: ["outros"],
};

const CATEGORY_ID_BY_INPUT = new Map<string, string>();

function normalizeCategoryInput(value: string): string {
  return (value || "")
    .toLowerCase()
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function registerCategoryInput(id: string, input: string) {
  const normalized = normalizeCategoryInput(input);
  if (!normalized) return;
  if (!CATEGORY_ID_BY_INPUT.has(normalized)) {
    CATEGORY_ID_BY_INPUT.set(normalized, id);
  }
}

for (const option of BUSINESS_CATEGORY_OPTIONS) {
  registerCategoryInput(option.id, option.id);
  registerCategoryInput(option.id, option.label);
}

for (const [id, aliases] of Object.entries(CATEGORY_INPUT_ALIASES_BY_ID)) {
  aliases.forEach((alias) => registerCategoryInput(id, alias));
}

export function getCategoryId(value: string): string {
  const normalized = normalizeCategoryInput(value);
  if (!normalized) return "other";
  return CATEGORY_ID_BY_INPUT.get(normalized) || "other";
}

export function getCategoryLabel(value: string): string {
  if (!value) return value;
  const categoryId = getCategoryId(value);
  return CATEGORY_LABEL_BY_ID[categoryId] || "Outros";
}

export function isBusinessVerified(business: Pick<Business, "owner_verified" | "owner_verified_until">): boolean {
  const verifiedUntil = business.owner_verified_until || null;
  return !!business.owner_verified && !!verifiedUntil && new Date(verifiedUntil).getTime() >= Date.now();
}

export function isFoodCategory(value: string): boolean {
  return getCategoryId(value) === "food";
}

export const COUNTRIES: Record<string, { name: string; states: Record<string, string> }> = {
  ca: {
    name: "Canadá",
    states: {
      qc: "Quebec",
      on: "Ontário",
      bc: "Colúmbia Britânica",
      ab: "Alberta",
      mb: "Manitoba",
      sk: "Saskatchewan",
      ns: "Nova Escócia",
      nb: "Nova Brunswick",
      nl: "Terra Nova e Labrador",
      pe: "Ilha do Príncipe Eduardo",
      yt: "Yukon",
      nt: "Territórios do Noroeste",
      nu: "Nunavut",
    },
  },
  us: {
    name: "Estados Unidos",
    states: {
      al: "Alabama",
      ak: "Alasca",
      az: "Arizona",
      ar: "Arkansas",
      ca: "Califórnia",
      co: "Colorado",
      ct: "Connecticut",
      de: "Delaware",
      fl: "Flórida",
      ga: "Geórgia",
      hi: "Havaí",
      id: "Idaho",
      il: "Illinois",
      in: "Indiana",
      ia: "Iowa",
      ks: "Kansas",
      ky: "Kentucky",
      la: "Louisiana",
      me: "Maine",
      md: "Maryland",
      ma: "Massachusetts",
      mi: "Michigan",
      mn: "Minnesota",
      ms: "Mississippi",
      mo: "Missouri",
      mt: "Montana",
      ne: "Nebraska",
      nv: "Nevada",
      nh: "New Hampshire",
      nj: "Nova Jersey",
      nm: "Novo México",
      ny: "Nova York",
      nc: "Carolina do Norte",
      nd: "Dakota do Norte",
      oh: "Ohio",
      ok: "Oklahoma",
      or: "Oregon",
      pa: "Pensilvânia",
      ri: "Rhode Island",
      sc: "Carolina do Sul",
      sd: "Dakota do Sul",
      tn: "Tennessee",
      tx: "Texas",
      ut: "Utah",
      vt: "Vermont",
      va: "Virgínia",
      wv: "Virgínia Ocidental",
      wi: "Wisconsin",
      wy: "Wyoming",
    },
  },
  pt: {
    name: "Portugal",
    states: {
      li: "Lisboa",
      po: "Porto",
      br: "Braga",
      co: "Coimbra",
      av: "Aveiro",
      fa: "Faro",
      se: "Setúbal",
      le: "Leiria",
      ev: "Évora",
      be: "Beja",
      vi: "Viana do Castelo",
      vr: "Vila Real",
      brg: "Bragança",
      gu: "Guarda",
      ca: "Castelo Branco",
      pa: "Portalegre",
      sa: "Santarém",
      vb: "Viseu",
    },
  },
  gb: {
    name: "Reino Unido",
    states: {
      eng: "Inglaterra",
      sct: "Escócia",
      wls: "Pa?s de Gales",
      nir: "Irlanda do Norte",
    },
  },
  de: {
    name: "Alemanha",
    states: {
      bw: "Baden-Württemberg",
      by: "Baviera",
      be: "Berlim",
      bb: "Brandemburgo",
      hb: "Bremen",
      hh: "Hamburgo",
      he: "Hesse",
      mv: "Mecklemburgo-Pomerânia Ocidental",
      ni: "Baixa Saxônia",
      nw: "Renânia do Norte-Vestfália",
      rp: "Renânia-Palatinado",
      sl: "Sarre",
      sn: "Saxônia",
      st: "Saxônia-Anhalt",
      sh: "Schleswig-Holstein",
      th: "Turíngia",
    },
  },
  jp: {
    name: "Jap?o",
    states: {
      tk: "Tóquio",
      os: "Osaka",
      ky: "Quioto",
      hk: "Hokkaido",
      fk: "Fukuoka",
      ai: "Aichi",
      kn: "Kanagawa",
      st: "Saitama",
    },
  },
  au: {
    name: "Austrália",
    states: {
      nsw: "Nova Gales do Sul",
      vic: "Vitória",
      qld: "Queensland",
      wa: "Austrália Ocidental",
      sa: "Austrália do Sul",
      tas: "Tasmânia",
    },
  },
  br: {
    name: "Brasil",
    states: {
      ac: "Acre",
      al: "Alagoas",
      ap: "Amapá",
      am: "Amazonas",
      ba: "Bahia",
      ce: "Ceará",
      df: "Distrito Federal",
      es: "Espírito Santo",
      go: "Goiás",
      ma: "Maranhão",
      mt: "Mato Grosso",
      ms: "Mato Grosso do Sul",
      mg: "Minas Gerais",
      pa: "Pará",
      pb: "Paraíba",
      pr: "Paraná",
      pe: "Pernambuco",
      pi: "Piauí",
      rj: "Rio de Janeiro",
      rn: "Rio Grande do Norte",
      rs: "Rio Grande do Sul",
      ro: "Rondônia",
      rr: "Roraima",
      sc: "Santa Catarina",
      sp: "São Paulo",
      se: "Sergipe",
      to: "Tocantins",
    },
  },
};

async function attachLocationDisplayNames(rows: Business[]): Promise<Business[]> {
  const locationIds = [...new Set(rows.map((row) => row.location_id).filter(Boolean))] as string[];
  if (locationIds.length === 0) return rows;

  const now = Date.now();
  const uncachedIds = locationIds.filter((id) => {
    const cached = locationNameCache.get(id);
    return !cached || cached.expiresAt <= now;
  });
  const idsToFetch = uncachedIds.filter((id) => !pendingLocationNameRequests.has(id));

  if (idsToFetch.length > 0) {
    const request = (async () => {
      const batches: string[][] = [];
      for (let index = 0; index < idsToFetch.length; index += LOCATION_QUERY_BATCH_SIZE) {
        batches.push(idsToFetch.slice(index, index + LOCATION_QUERY_BATCH_SIZE));
      }

      const results = await Promise.all(batches.map((batch) =>
        supabase.from("business_locations").select("id, display_name_pt_br").in("id", batch)
      ));
      const failed = results.find((result) => result.error)?.error;
      if (failed) throw failed;

      const namesById = new Map(
        results.flatMap((result) => result.data || [])
          .map((location) => [location.id, location.display_name_pt_br || null] as const),
      );
      const expiresAt = Date.now() + LOCATION_NAME_CACHE_TTL_MS;
      for (const id of idsToFetch) {
        locationNameCache.set(id, { value: namesById.get(id) ?? null, expiresAt });
      }
      return namesById;
    })();

    for (const id of idsToFetch) {
      const pending = request
        .then((namesById) => namesById.get(id) ?? null)
        .finally(() => {
          if (pendingLocationNameRequests.get(id) === pending) pendingLocationNameRequests.delete(id);
        });
      pendingLocationNameRequests.set(id, pending);
    }
  }

  const namesById = new Map<string, string | null>();
  try {
    await Promise.all(locationIds.map(async (id) => {
      const cached = locationNameCache.get(id);
      const value = cached && cached.expiresAt > Date.now()
        ? cached.value
        : await pendingLocationNameRequests.get(id);
      namesById.set(id, value ?? null);
    }));
  } catch (error) {
    console.warn("[business-locations] Cache lookup failed; keeping stored display names:", error);
    return rows;
  }

  return rows.map((row) => ({
    ...row,
    location_display_name_pt_br: row.location_id
      ? namesById.get(row.location_id) || row.location_display_name_pt_br || null
      : row.location_display_name_pt_br || null,
  }));
}

export function toFrontend(
  b: Business,
  ownerName?: string,
  options?: { allowFollowExternalLinks?: boolean; includeOwnerDetails?: boolean }
): BusinessFrontend {
  const categoryId = getCategoryId((b as any).category_id || "");
  const verifiedUntil = b.owner_verified_until || null;
  const isVerifiedByDate = isBusinessVerified(b);
  const moderationStatus =
    b.moderation_status === "pending" || b.moderation_status === "rejected"
      ? b.moderation_status
      : "approved";
  return {
    id: b.id,
    ...(options?.includeOwnerDetails && b.owner_id ? { ownerId: b.owner_id } : {}),
    ...(options?.includeOwnerDetails && ownerName ? { ownerName } : {}),
    name: b.name,
    slug: b.slug,
    categoryId,
    category: getCategoryLabel(categoryId),
    primaryActivity: b.primary_activity || "",
    primaryActivityCustom: b.primary_activity_custom || "",
    description: b.description,
    heroImage: b.hero_image || "",
    logoUrl: b.logo_url || "",
    address: {
      street: b.street || "",
      city: b.city || "",
      citySlug: b.city_slug || "",
      cityDisplayName: b.location_display_name_pt_br || "",
      state: b.state || "",
      country: b.country || "",
      countryCode: b.country_code || "",
      stateCode: b.state_code || "",
      postalCode: b.postal_code || "",
      lat: b.lat,
      lng: b.lng,
    },
    attendanceType:
      b.attendance_type === "online" || b.attendance_type === "hibrido"
        ? b.attendance_type
        : "presencial",
    services: b.services || [],
    serviceItems: b.service_items || [],
    keywords: b.keywords || [],
    menu: b.menu || [],
    menuPdfUrl: b.menu_pdf_url || "",
    isBrazilianOwned: !!b.is_brazilian_owned,
    servesPortuguese: !!b.serves_portuguese,
    isVeganFriendly: !!b.is_vegan_friendly,
    isVegetarianFriendly: !!b.is_vegetarian_friendly,
    isGlutenFreeFriendly: !!b.is_gluten_free_friendly,
    photos: b.photos || [],
    phone: b.phone || "",
    email: b.email || "",
    website: b.website || "",
    instagram: b.instagram || undefined,
    facebook: b.facebook || undefined,
    whatsapp: b.whatsapp || undefined,
    allowFollowExternalLinks: !!options?.allowFollowExternalLinks,
    reviews: (b.reviews || []).map((r: any) => ({
      id: r.id,
      business_id: r.business_id || r.businessId,
      user_id: r.user_id || r.userId,
      user_name: r.user_name || r.userName || "Usuário",
      rating: r.rating,
      comment: r.comment,
      created_at: r.created_at || r.createdAt,
    })) as Review[],
    averageRating: b.average_rating || 0,
    ownerVerified: isVerifiedByDate,
    ownerVerifiedUntil: verifiedUntil || undefined,
    moderationStatus,
    moderationReviewedAt: b.moderation_reviewed_at || undefined,
    moderationReviewedBy: b.moderation_reviewed_by || undefined,
    openingHours: b.opening_hours || [],
    promotions: b.promotions || [],
    events: b.events || [],
    createdAt: b.created_at,
    updatedAt: b.updated_at || b.created_at,
  };
}

function buildFollowLinksBusinessIdSet(ids: string[]): Set<string> {
  return new Set(ids.map((id) => String(id || "").trim()).filter(Boolean));
}

function mergeBusinessEvents(
  legacyEvents: Business["events"] | undefined,
  linkedEvents: CommunityEvent[]
) {
  const fromLinked = linkedEvents.map((evt) => ({
    title: evt.title,
    description: evt.description || "",
    date: evt.date,
    location: evt.location,
    isFree: !!evt.is_free,
    price: evt.price || "",
    flyerUrl: evt.flyer_url || "",
    ticketUrl: evt.ticket_url || "",
  }));

  const safeLegacy = (legacyEvents || []).filter(
    (evt): evt is NonNullable<typeof evt> =>
      !!evt && typeof evt === "object"
  );
  const merged = [...safeLegacy, ...fromLinked];
  const seen = new Set<string>();
  return merged
    .filter((evt) => !!evt && typeof evt === "object")
    .filter((evt) => {
      const key = `${(evt.title || "").trim().toLowerCase()}|${evt.date || ""}|${(evt.location || "").trim().toLowerCase()}`;
      if (!key.replace(/\|/g, "").trim()) return false;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((evt) => ({
      title: String(evt.title || "").trim(),
      description: String(evt.description || "").trim(),
      date: String(evt.date || "").trim(),
      location: String(evt.location || "").trim(),
      isFree: Boolean(evt.isFree),
      price: String(evt.price || "").trim(),
      flyerUrl: String(evt.flyerUrl || "").trim(),
      ticketUrl: String(evt.ticketUrl || "").trim(),
    }))
    .filter((evt) => evt.title || evt.date || evt.location);
}

export async function getPublicBusinessDirectoryIndex(): Promise<BusinessFrontend[]> {
  // This index is used only to calculate public directory and home aggregates.
  // Keep it intentionally compact: descriptions, contact data, galleries and
  // services are loaded only for the business cards/pages that actually need them.
  const columns = [
    "id", "name", "slug", "category_id", "primary_activity", "primary_activity_custom", "logo_url", "hero_image",
    "city", "city_slug", "location_id", "state", "country", "country_code", "state_code",
    "lat", "lng", "attendance_type", "average_rating", "owner_verified", "owner_verified_until",
    "created_at", "updated_at",
  ].join(",");
  const pageSize = 1000;
  const rows: Business[] = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("businesses")
      .select(columns)
      .or("moderation_status.eq.approved,moderation_status.is.null")
      .order("created_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) throw error;
    const pageRows = (data || []) as unknown as Business[];
    rows.push(...pageRows);
    if (pageRows.length < pageSize) break;
  }

  return (await attachLocationDisplayNames(rows)).map((row) => toFrontend(row));
}

export type PublicDirectoryCount = {
  code?: string;
  key?: string;
  slug?: string;
  label?: string;
  count: number;
};

export type PublicDirectoryAggregate = {
  routeExists: boolean;
  countryCounts: Array<{ code: string; count: number }>;
  stateCounts: Array<{ code: string; label: string; count: number }>;
  cityCounts: Array<{ slug: string; label: string; count: number }>;
  categoryCounts: Array<{ key: string; count: number }>;
  scopeTotal: number;
  scopeVerifiedTotal: number;
  scopeLatestCreatedAt?: string;
  currentTotal: number;
  totalPages: number;
  pageBusinesses: BusinessFrontend[];
};

type PublicDirectoryRpcPayload = {
  route_exists?: boolean;
  country_counts?: PublicDirectoryCount[];
  state_counts?: PublicDirectoryCount[];
  city_counts?: PublicDirectoryCount[];
  category_counts?: PublicDirectoryCount[];
  scope_total?: number;
  scope_verified_total?: number;
  scope_latest_created_at?: string | null;
  current_total?: number;
  total_pages?: number;
  page_businesses?: Record<string, unknown>[];
};

function toPublicDirectoryBusiness(row: Record<string, unknown>): BusinessFrontend {
  const attendanceType = row.attendance_type === "online" || row.attendance_type === "hibrido"
    ? row.attendance_type
    : "presencial";
  const numericCoordinate = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;

  return toFrontend({
    id: String(row.id || ""),
    name: String(row.name || ""),
    slug: String(row.slug || ""),
    category_id: String(row.category_id || "other"),
    primary_activity: typeof row.primary_activity === "string" ? row.primary_activity : null,
    primary_activity_custom: typeof row.primary_activity_custom === "string" ? row.primary_activity_custom : null,
    description: "",
    hero_image: typeof row.hero_image === "string" ? row.hero_image : null,
    logo_url: typeof row.logo_url === "string" ? row.logo_url : null,
    street: typeof row.street === "string" ? row.street : null,
    city: typeof row.city === "string" ? row.city : null,
    city_slug: typeof row.city_slug === "string" ? row.city_slug : null,
    location_id: typeof row.location_id === "string" ? row.location_id : null,
    location_display_name_pt_br: typeof row.location_display_name_pt_br === "string" ? row.location_display_name_pt_br : null,
    state: typeof row.state === "string" ? row.state : null,
    country: typeof row.country === "string" ? row.country : null,
    country_code: typeof row.country_code === "string" ? row.country_code : null,
    state_code: typeof row.state_code === "string" ? row.state_code : null,
    postal_code: typeof row.postal_code === "string" ? row.postal_code : null,
    lat: numericCoordinate(row.lat),
    lng: numericCoordinate(row.lng),
    attendance_type: attendanceType,
    services: [],
    service_items: [],
    keywords: [],
    menu: [],
    photos: [],
    phone: null,
    email: null,
    website: null,
    instagram: null,
    facebook: null,
    whatsapp: null,
    reviews: [],
    average_rating: typeof row.average_rating === "number" ? row.average_rating : 0,
    owner_verified: row.owner_verified === true,
    owner_verified_until: typeof row.owner_verified_until === "string" ? row.owner_verified_until : null,
    moderation_status: "approved",
    created_at: typeof row.created_at === "string" ? row.created_at : "",
    updated_at: typeof row.updated_at === "string" ? row.updated_at : undefined,
  } as Business);
}

export async function getPublicBusinessDirectoryAggregate(params: {
  countryCode?: string;
  stateCode?: string;
  citySlug?: string;
  categoryId?: string;
  page?: number;
}): Promise<PublicDirectoryAggregate> {
  const { data, error } = await supabase.rpc("get_public_business_directory", {
    p_country_code: params.countryCode || null,
    p_state_code: params.stateCode || null,
    p_city_slug: params.citySlug || null,
    p_category_id: params.categoryId || null,
    p_page: Math.max(1, Math.floor(params.page || 1)),
    p_page_size: 10,
  });

  if (error) throw error;

  const payload = (data || {}) as unknown as PublicDirectoryRpcPayload;
  const counts = (value: unknown): PublicDirectoryCount[] => Array.isArray(value) ? value : [];
  const numberValue = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;

  return {
    routeExists: payload.route_exists !== false,
    countryCounts: counts(payload.country_counts)
      .map((item) => ({ code: String(item.code || ""), count: numberValue(item.count) }))
      .filter((item) => item.code),
    stateCounts: counts(payload.state_counts)
      .map((item) => ({ code: String(item.code || ""), label: String(item.label || item.code || ""), count: numberValue(item.count) }))
      .filter((item) => item.code),
    cityCounts: counts(payload.city_counts)
      .map((item) => ({ slug: String(item.slug || ""), label: String(item.label || item.slug || ""), count: numberValue(item.count) }))
      .filter((item) => item.slug),
    categoryCounts: counts(payload.category_counts)
      .map((item) => ({ key: String(item.key || ""), count: numberValue(item.count) }))
      .filter((item) => item.key),
    scopeTotal: numberValue(payload.scope_total),
    scopeVerifiedTotal: numberValue(payload.scope_verified_total),
    scopeLatestCreatedAt: typeof payload.scope_latest_created_at === "string" ? payload.scope_latest_created_at : undefined,
    currentTotal: numberValue(payload.current_total),
    totalPages: Math.max(1, numberValue(payload.total_pages) || 1),
    pageBusinesses: (Array.isArray(payload.page_businesses) ? payload.page_businesses : [])
      .map((row) => toPublicDirectoryBusiness(row)),
  };
}

export async function getRecentBusinessesForRegion(params: {
  city?: string;
  countryCode?: string;
  stateCode?: string;
  originLat?: number;
  originLng?: number;
  limit?: number;
  fallbackRadiusKm?: number;
}): Promise<BusinessFrontend[]> {
  const limit = Math.max(1, Math.min(params.limit ?? 5, 5));
  const city = String(params.city || "").trim();
  const countryCode = String(params.countryCode || "").trim().toLowerCase();
  const stateCode = String(params.stateCode || "").trim().toLowerCase();

  const findByLocation = async (location: {
    city?: string;
    countryCode?: string;
    stateCode?: string;
  }) => getBusinessesByPublicSearchRpc({
    key: "home-recent-businesses",
    page: 1,
    limit,
    query: "",
    categoryId: null,
    queryCategoryIds: [],
    city: location.city || null,
    cityAliases: location.city ? [location.city] : [],
    location: null,
    countryCode: location.countryCode || null,
    stateCode: location.stateCode || null,
    radiusKm: null,
    originLat: null,
    originLng: null,
  });

  // Prefer recent listings in the user's city, then broaden to its region.
  if (city) {
    try {
      const cityResult = await findByLocation({ city, countryCode, stateCode });
      if (cityResult.items.length > 0) return cityResult.items;
    } catch {
      // Try the broader location and radius fallbacks below.
    }
  }

  if (countryCode || stateCode) {
    try {
      const regionResult = await findByLocation({ countryCode, stateCode });
      if (regionResult.items.length > 0) return regionResult.items;
    } catch {
      // Use the coordinate fallback when the regional query is unavailable.
    }
  }

  if (Number.isFinite(params.originLat) && Number.isFinite(params.originLng)) {
    try {
      const nearbyResult = await getBusinessesByRadiusRpc({
        originLat: params.originLat as number,
        originLng: params.originLng as number,
        radiusKm: Math.max(1, params.fallbackRadiusKm ?? 500),
        limit,
        offset: 0,
      });
      return nearbyResult.items;
    } catch {
      // Keep the SSR list if the radius RPC is unavailable.
    }
  }

  return [];
}

// Similar-business cards need only businesses in the same category and country.
// Querying this small candidate set keeps business-page SSR independent from the
// full directory payload (profiles, galleries, reviews and unrelated businesses).
export async function getPublicBusinessSearchIndex(): Promise<BusinessFrontend[]> {
  const columns = [
    "id", "name", "slug", "category_id", "primary_activity", "primary_activity_custom",
    "description", "hero_image", "logo_url", "street", "city", "city_slug", "state",
    "country", "country_code", "state_code", "postal_code", "lat", "lng", "attendance_type",
    "services", "service_items", "keywords", "menu", "is_vegan_friendly",
    "is_vegetarian_friendly", "is_gluten_free_friendly", "average_rating", "owner_verified",
    "owner_verified_until", "moderation_status", "created_at", "updated_at", "events",
  ].join(",");
  const pageSize = 1000;
  const rows: Business[] = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("businesses")
      .select(columns)
      .or("moderation_status.eq.approved,moderation_status.is.null")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);

    if (error) throw error;
    const pageRows = (data || []) as unknown as Business[];
    rows.push(...pageRows);
    if (pageRows.length < pageSize) break;
  }

  if (rows.length === 0) return [];

  const linkedEvents = await fetchInFilterBatches<CommunityEvent>(
    rows.map((business) => business.id),
    (batch) => supabase.from("events").select(PUBLIC_EVENT_SELECT).in("business_id", batch).eq("status", "published"),
    "public-search-events",
  );

  const linkedEventsByBusinessId = linkedEvents.reduce((acc, event) => {
    const events = acc.get(event.business_id) || [];
    events.push(event);
    acc.set(event.business_id, events);
    return acc;
  }, new Map<string, CommunityEvent[]>());

  return rows.map((business) =>
    toFrontend({
      ...business,
      events: mergeBusinessEvents(business.events, linkedEventsByBusinessId.get(business.id) || []),
    } as Business)
  );
}

export async function getSimilarBusinessesForBusiness(
  business: BusinessFrontend,
  limit = 3,
): Promise<BusinessFrontend[]> {
  const categoryId = getCategoryId(business.categoryId);
  const countryCode = String(business.address.countryCode || "").trim().toLowerCase();

  if (!categoryId || !countryCode) return [];

  const columns = [
    "id", "name", "slug", "category_id", "description", "hero_image", "logo_url",
    "city", "city_slug", "state", "country", "country_code", "state_code",
    "lat", "lng", "attendance_type", "services", "is_vegan_friendly",
    "is_vegetarian_friendly", "is_gluten_free_friendly", "average_rating",
    "owner_verified", "owner_verified_until", "moderation_status", "created_at", "updated_at",
  ].join(",");

  const { data, error } = await supabase
    .from("businesses")
    .select(columns)
    .or("moderation_status.eq.approved,moderation_status.is.null")
    .eq("category_id", categoryId)
    .eq("country_code", countryCode)
    .neq("id", business.id);

  if (error) throw error;

  return getSimilarBusinesses(
    business,
    ((data || []) as unknown as Business[]).map((row) => toFrontend(row)),
    limit,
  );
}

async function getAllBusinessesWithSelect(
  selectColumns: string,
  includeOwnerDetails = false,
): Promise<BusinessFrontend[]> {
  const pageSize = 1000;
  const businessRows: Business[] = [];

  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1;
    const { data } = await supabase
      .from("businesses")
      .select(selectColumns)
      .or("moderation_status.eq.approved,moderation_status.is.null")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    const pageRows = (data || []) as unknown as Business[];
    businessRows.push(...pageRows);
    if (pageRows.length < pageSize) break;
  }

  if (businessRows.length === 0) return [];

  const ownerIds = includeOwnerDetails
    ? [...new Set(businessRows.map((b: Business) => b.owner_id).filter(Boolean))]
    : [];
  const businessIds = businessRows.map((b) => b.id);
  const [profiles, linkedEvents, followLinkIds, enrichedBusinessRows] = await Promise.all([
    ownerIds.length > 0
      ? fetchInFilterBatches<{ id: string; name: string }>(
          ownerIds,
          (batch) => supabase.from("public_profiles").select("id, name").in("id", batch),
          "all-business-profiles",
        )
      : Promise.resolve([]),
    fetchInFilterBatches<CommunityEvent>(
      businessIds,
      (batch) => supabase.from("events").select(PUBLIC_EVENT_SELECT).in("business_id", batch).eq("status", "published"),
      "all-business-events",
    ),
    getFollowLinksBusinessIds(),
    attachLocationDisplayNames(businessRows),
  ]);

  const ownerNames = new Map<string, string>(
    profiles.map((p) => [p.id, p.name])
  );

  const linkedEventsByBusinessId = linkedEvents.reduce((acc, evt) => {
    const key = evt.business_id;
    const list = acc.get(key) || [];
    list.push(evt);
    acc.set(key, list);
    return acc;
  }, new Map<string, CommunityEvent[]>());

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(followLinkIds);

  return enrichedBusinessRows.map((b) =>
    toFrontend(
      {
        ...b,
        events: mergeBusinessEvents(b.events, linkedEventsByBusinessId.get(b.id) || []),
      } as Business,
      ownerNames.get(b.owner_id),
      {
        allowFollowExternalLinks: followLinksBusinessIds.has(b.id),
        includeOwnerDetails,
      }
    )
  );
}

export async function getAllBusinesses(): Promise<BusinessFrontend[]> {
  return getAllBusinessesWithSelect("*", true);
}

export async function getAllPublicBusinesses(): Promise<BusinessFrontend[]> {
  return getAllBusinessesWithSelect(PUBLIC_BUSINESS_SELECT);
}

async function hydratePublicSearchBusinessIds(ids: string[]): Promise<BusinessFrontend[]> {
  if (ids.length === 0) return [];

  const { data, error } = await supabase
    .from("businesses")
    .select(PUBLIC_BUSINESS_SELECT)
    .or("moderation_status.eq.approved,moderation_status.is.null")
    .in("id", ids);

  if (error) throw error;

  const byId = new Map(
    (await attachLocationDisplayNames((data || []) as unknown as Business[])).map((business) => [
      business.id,
      toFrontend(business),
    ])
  );

  return ids.map((id) => byId.get(id)).filter(Boolean) as BusinessFrontend[];
}

type PublicSearchBusinessIds = {
  ids: string[];
  totalCount: number;
};

async function getPublicSearchBusinessIds(
  params: PublicSearchPageRequest,
): Promise<PublicSearchBusinessIds> {
  const { data, error } = await supabase.rpc("search_public_businesses", {
    p_limit: Math.max(1, Math.min(params.limit, 100)),
    p_offset: Math.max(0, (params.page - 1) * params.limit),
    p_query: params.query || null,
    p_category_id: params.categoryId,
    p_query_category_ids: params.queryCategoryIds.length > 0 ? params.queryCategoryIds : null,
    p_city: params.city,
    p_city_aliases: params.cityAliases.length > 0 ? params.cityAliases : null,
    p_location: params.location,
    p_country_code: params.countryCode,
    p_state_code: params.stateCode,
    p_origin_lat: params.originLat,
    p_origin_lng: params.originLng,
    p_radius_km: params.radiusKm,
  });

  if (error) {
    throw new Error(`[search_public_businesses] ${error.message}`);
  }

  const rpcRows = (data || []) as unknown as Array<{ business_id?: unknown; total_count?: unknown }>;
  const ids: string[] = Array.from(
    new Set(
      rpcRows
        .map((row) => row.business_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );
  let totalCount = Number(rpcRows[0]?.total_count || 0);

  // Window counts are not returned when an invalid page offset has no rows.
  // Read one row from the first page so the UI can normalize that URL instead
  // of incorrectly treating a later page as an empty search.
  if (ids.length === 0 && params.page > 1) {
    const { data: firstPage, error: firstPageError } = await supabase.rpc("search_public_businesses", {
      p_limit: 1,
      p_offset: 0,
      p_query: params.query || null,
      p_category_id: params.categoryId,
      p_query_category_ids: params.queryCategoryIds.length > 0 ? params.queryCategoryIds : null,
      p_city: params.city,
      p_city_aliases: params.cityAliases.length > 0 ? params.cityAliases : null,
      p_location: params.location,
      p_country_code: params.countryCode,
      p_state_code: params.stateCode,
      p_origin_lat: params.originLat,
      p_origin_lng: params.originLng,
      p_radius_km: params.radiusKm,
    });
    if (firstPageError) throw new Error(`[search_public_businesses] ${firstPageError.message}`);
    const firstPageRows = (firstPage || []) as unknown as Array<{ total_count?: unknown }>;
    totalCount = Number(firstPageRows[0]?.total_count || 0);
  }

  return { ids, totalCount };
}

export async function getBusinessesByPublicSearchRpc(
  params: PublicSearchPageRequest,
): Promise<{ items: BusinessFrontend[]; totalCount: number }> {
  const { ids, totalCount } = await getPublicSearchBusinessIds(params);
  return {
    items: await hydratePublicSearchBusinessIds(ids),
    totalCount,
  };
}

function toBusinessMapMarker(row: {
  id: string;
  name: string;
  slug: string;
  category_id?: string | null;
  street?: string | null;
  city?: string | null;
  city_slug?: string | null;
  country_code?: string | null;
  state_code?: string | null;
  lat?: number | null;
  lng?: number | null;
  attendance_type?: string | null;
}): BusinessMapMarker {
  const attendanceType = row.attendance_type === "online" || row.attendance_type === "hibrido"
    ? row.attendance_type
    : "presencial";
  const city = String(row.city || "");

  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    category: getCategoryLabel(String(row.category_id || "")),
    attendanceType,
    address: {
      street: String(row.street || ""),
      city,
      citySlug: String(row.city_slug || ""),
      cityDisplayName: getCityDisplayName(city, row.country_code),
      countryCode: String(row.country_code || ""),
      stateCode: String(row.state_code || ""),
      lat: Number(row.lat || 0),
      lng: Number(row.lng || 0),
    },
  };
}

export async function getAllBusinessMapMarkersByPublicSearchRpc(
  params: Omit<PublicSearchPageRequest, "page" | "limit" | "key">,
): Promise<BusinessMapMarker[]> {
  const pageSize = 100;
  const markers: BusinessMapMarker[] = [];
  let page = 1;
  let fetched = 0;
  let totalCount: number;

  while (true) {
    const pageResult = await getPublicSearchBusinessIds({
      ...params,
      page,
      limit: pageSize,
      key: "map",
    });
    totalCount = pageResult.totalCount;
    if (pageResult.ids.length === 0) break;

    const { data, error } = await supabase
      .from("businesses")
      .select(PUBLIC_MAP_BUSINESS_SELECT)
      .or("moderation_status.eq.approved,moderation_status.is.null")
      .in("id", pageResult.ids);

    if (error) throw error;

    const byId = new Map(
      ((data || []) as Array<Parameters<typeof toBusinessMapMarker>[0]>).map((row) => [row.id, toBusinessMapMarker(row)]),
    );
    pageResult.ids.forEach((id) => {
      const marker = byId.get(id);
      if (marker) markers.push(marker);
    });

    fetched += pageResult.ids.length;
    if (pageResult.ids.length < pageSize || fetched >= totalCount) break;
    page += 1;
  }

  return markers;
}

export async function getAllBusinessesByPublicSearchRpc(
  params: Omit<PublicSearchPageRequest, "page" | "limit" | "key">,
): Promise<BusinessFrontend[]> {
  const pageSize = 100;
  const businesses: BusinessFrontend[] = [];
  let page = 1;
  let totalCount: number;
  let fetched = 0;

  do {
    const result = await getBusinessesByPublicSearchRpc({
      ...params,
      page,
      limit: pageSize,
      key: "map",
    });
    businesses.push(...result.items);
    totalCount = result.totalCount;
    fetched += pageSize;
    page += 1;
  } while (fetched < totalCount);

  return businesses;
}
export async function getBusinessesByRadiusRpc(params: {
  originLat: number;
  originLng: number;
  radiusKm: number;
  limit?: number;
  offset?: number;
  categoryId?: string;
  countryCode?: string;
  stateCode?: string;
  query?: string;
  city?: string;
}): Promise<{ items: BusinessFrontend[]; totalCount: number }> {
  const requestedLimit = Math.max(1, params.limit ?? 300);
  const requestedOffset = Math.max(0, params.offset ?? 0);

  const { data: hits, error: rpcError } = await supabase.rpc("search_businesses_radius", {
    p_origin_lat: params.originLat,
    p_origin_lng: params.originLng,
    p_radius_km: params.radiusKm,
    // Para combinar corretamente com online e evitar duplicação entre páginas,
    // buscamos a janela acumulada até a página atual e paginamos no merge final.
    p_limit: requestedLimit,
    p_offset: requestedOffset,
    p_category_id: params.categoryId || null,
    p_country_code: params.countryCode || null,
    p_state_code: params.stateCode || null,
    p_query: (params.query || "").trim() || null,
    p_city: (params.city || "").trim() || null,
  });

  if (rpcError) {
    throw new Error(`[search_businesses_radius] ${rpcError.message}`);
  }

  const orderedIds: string[] = Array.from(
    new Set(
      (hits || [])
        .map((r: any) => r?.business_id)
        .filter((id: any): id is string => typeof id === "string" && id.length > 0)
    )
  );
  const physicalTotalCount = Number((hits && hits[0]?.total_count) ?? 0);

  if (orderedIds.length === 0) {
    return { items: [], totalCount: physicalTotalCount };
  }

  const { data: physicalRows } = await supabase
    .from("businesses")
    .select(PUBLIC_BUSINESS_SELECT)
    .or("moderation_status.eq.approved,moderation_status.is.null")
    .in("id", orderedIds);

  const physical = (physicalRows || []) as unknown as Business[];

  const businessIds = physical.map((b) => b.id);
  const [linkedEvents, followLinkIds, businessRows] = await Promise.all([
    fetchInFilterBatches<CommunityEvent>(
      businessIds,
      (batch) => supabase.from("events").select(PUBLIC_EVENT_SELECT).in("business_id", batch).eq("status", "published"),
      "radius-search-events",
    ),
    getFollowLinksBusinessIds(),
    attachLocationDisplayNames(physical),
  ]);

  const linkedEventsByBusinessId = linkedEvents.reduce((acc, evt) => {
    const key = evt.business_id as string;
    const list = acc.get(key) || [];
    list.push(evt);
    acc.set(key, list);
    return acc;
  }, new Map<string, CommunityEvent[]>());

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(followLinkIds);

  const byId = new Map<string, BusinessFrontend>(
    businessRows.map((b) => [
      b.id,
      toFrontend(
        {
          ...b,
          events: mergeBusinessEvents(b.events, linkedEventsByBusinessId.get(b.id) || []),
        } as Business,
        undefined,
        { allowFollowExternalLinks: followLinksBusinessIds.has(b.id) }
      ),
    ])
  );

  const pageIds = orderedIds.filter((id) => byId.has(id));

  return {
    items: pageIds.map((id) => byId.get(id)).filter(Boolean) as BusinessFrontend[],
    totalCount: physicalTotalCount,
  };
}

export async function getAllBusinessesByRadiusRpc(params: {
  originLat: number;
  originLng: number;
  radiusKm: number;
  categoryId?: string;
  countryCode?: string;
  stateCode?: string;
  query?: string;
  city?: string;
}): Promise<BusinessFrontend[]> {
  const batchSize = 500;
  const collected: BusinessFrontend[] = [];
  const seenIds = new Set<string>();
  let offset = 0;

  while (true) {
    const page = await getBusinessesByRadiusRpc({
      ...params,
      limit: batchSize,
      offset,
    });

    page.items.forEach((business) => {
      if (seenIds.has(business.id)) return;
      seenIds.add(business.id);
      collected.push(business);
    });

    offset += batchSize;
    if (page.items.length < batchSize || offset >= page.totalCount) break;
  }

  return collected;
}

type BusinessRoutePath = {
  countryCode: string;
  stateCode: string;
  citySlug: string;
  slug: string;
};

const KNOWN_LEGACY_BUSINESS_PATHS = new Map<string, BusinessRoutePath>([
  ["ca/qc/montreal/tapi-go-montreal", { countryCode: "ca", stateCode: "qc", citySlug: "montreal", slug: "tapi-go" }],
  ["ca/qc/mirabel/chez-luma-hotel-para-caes", { countryCode: "ca", stateCode: "qc", citySlug: "mirabel", slug: "chez-luma" }],
]);

function normalizeBusinessRoutePart(value: string) {
  return (value || "").trim().toLowerCase();
}

function getBusinessRoutePathKey(
  countryCode: string,
  stateCode: string,
  citySlug: string,
  slug: string,
) {
  return [countryCode, stateCode, citySlug, slug]
    .map(normalizeBusinessRoutePart)
    .join("/");
}

export async function getBusinessByHistoricalPath(
  countryCode: string,
  stateCode: string,
  citySlug: string,
  slug: string,
): Promise<BusinessFrontend | null> {
  const normalizedCountry = normalizeBusinessRoutePart(countryCode);
  const normalizedState = normalizeBusinessRoutePart(stateCode);
  const normalizedCity = normalizeBusinessRoutePart(citySlug);
  const normalizedSlug = normalizeBusinessRoutePart(slug);
  if (!normalizedCountry || !normalizedState || !normalizedCity || !normalizedSlug) return null;

  const knownTarget = KNOWN_LEGACY_BUSINESS_PATHS.get(
    getBusinessRoutePathKey(normalizedCountry, normalizedState, normalizedCity, normalizedSlug),
  );
  if (knownTarget) {
    return getBusinessBySlug(
      knownTarget.countryCode,
      knownTarget.stateCode,
      knownTarget.citySlug,
      knownTarget.slug,
    );
  }

  const { data: history, error } = await supabase
    .from("business_slug_history")
    .select("business_id")
    .eq("country_slug", normalizedCountry)
    .eq("region_slug", normalizedState)
    .eq("city_slug", normalizedCity)
    .eq("old_business_slug", normalizedSlug)
    .maybeSingle();
  if (error) throw error;

  if (history?.business_id) {
    // Resolve the current record so a historic URL always reaches the final canonical URL in one hop.
    return getBusinessById(history.business_id);
  }

  return null;
}

function normalizeBusinessUrlPath(path: string): string {
  const pathname = (path || "").split(/[?#]/, 1)[0];
  const segments = pathname.split("/").filter(Boolean).map((segment) => {
    try {
      return decodeURIComponent(segment).toLowerCase();
    } catch {
      return segment.toLowerCase();
    }
  });
  return `/${segments.join("/")}`;
}

export async function isBusinessUrlTombstoned(path: string): Promise<boolean> {
  const routePath = normalizeBusinessUrlPath(path);
  if (routePath === "/") return false;

  const { data, error } = await supabase
    .from("business_url_tombstones")
    .select("route_path")
    .eq("route_path", routePath)
    .maybeSingle();

  if (error) throw error;

  return !!data;
}

export async function getBusinessBySlug(
  countryCode: string,
  stateCode: string,
  city: string,
  slug: string
): Promise<BusinessFrontend | null> {
  const { data, error } = await supabase
    .from("businesses")
    .select(PUBLIC_BUSINESS_DETAIL_SELECT)
    .or("moderation_status.eq.approved,moderation_status.is.null")
    .eq("country_code", countryCode.toLowerCase())
    .eq("state_code", stateCode.toLowerCase())
    // Removemos o filtro exato de cidade pois o slug ja a anico e a cidade na URL pode estar slugificada
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw error;

  if (!data) return null;

  const biz = data as unknown as Business;

  const { data: reviews } = await supabase
    .from("reviews")
    .select(PUBLIC_REVIEW_SELECT)
    .eq("business_id", biz.id)
    .order("created_at", { ascending: false });

  const reviewUserIds = Array.from(
    new Set((reviews || []).map((r: any) => r.user_id).filter((id: any) => typeof id === "string" && id.length > 0))
  ) as string[];
  const { data: reviewProfiles } =
    reviewUserIds.length > 0
      ? await supabase.from("public_profiles").select("id, avatar").in("id", reviewUserIds)
      : { data: [] as Array<{ id: string; avatar: string | null }> };
  const reviewAvatarByUserId = new Map(
    (reviewProfiles || []).map((p: { id: string; avatar: string | null }) => [p.id, p.avatar || null])
  );

  biz.reviews = (reviews || []).map(r => ({
    id: r.id,
    business_id: r.business_id,
    user_id: r.user_id,
    user_name: r.user_name || "Usuário",
    user_avatar: r.user_id ? (reviewAvatarByUserId.get(r.user_id) || null) : null,
    rating: r.rating,
    comment: r.comment,
    created_at: r.created_at,
  })) as Review[];

  const { data: linkedEventsRows } = await supabase
    .from("events")
    .select(PUBLIC_EVENT_SELECT)
    .eq("business_id", biz.id)
    .eq("status", "published");

  biz.events = mergeBusinessEvents(biz.events, (linkedEventsRows || []) as CommunityEvent[]);

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(await getFollowLinksBusinessIds());
  const [enrichedBiz] = await attachLocationDisplayNames([biz]);
  return toFrontend(enrichedBiz, undefined, { allowFollowExternalLinks: followLinksBusinessIds.has(biz.id) });
}

export async function getBusinessByCountryAndSlug(
  countryCode: string,
  slug: string
): Promise<BusinessFrontend | null> {
  const { data, error } = await supabase
    .from("businesses")
    .select(PUBLIC_BUSINESS_DETAIL_SELECT)
    .or("moderation_status.eq.approved,moderation_status.is.null")
    .eq("country_code", countryCode.toLowerCase())
    .eq("slug", slug)
    .maybeSingle();
  if (error) throw error;

  if (!data) return null;

  const biz = data as unknown as Business;

  const { data: reviews } = await supabase
    .from("reviews")
    .select(PUBLIC_REVIEW_SELECT)
    .eq("business_id", biz.id)
    .order("created_at", { ascending: false });

  biz.reviews = (reviews || []).map((r: any) => ({
    id: r.id,
    business_id: r.business_id,
    user_id: r.user_id,
    user_name: r.user_name || "Usuário",
    rating: r.rating,
    comment: r.comment,
    created_at: r.created_at,
  })) as Review[];

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(await getFollowLinksBusinessIds());
  const [enrichedBiz] = await attachLocationDisplayNames([biz]);
  return toFrontend(enrichedBiz, undefined, { allowFollowExternalLinks: followLinksBusinessIds.has(biz.id) });
}

export async function getBusinessById(
  id: string,
  options?: { includeUnapproved?: boolean }
): Promise<BusinessFrontend | null> {
  let query = supabase.from("businesses").select(PUBLIC_BUSINESS_DETAIL_SELECT).eq("id", id);
  if (!options?.includeUnapproved) {
    query = query.or("moderation_status.eq.approved,moderation_status.is.null");
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const biz = data as unknown as Business;

  const { data: reviews } = await supabase
    .from("reviews")
    .select(PUBLIC_REVIEW_SELECT)
    .eq("business_id", biz.id)
    .order("created_at", { ascending: false });

  biz.reviews = (reviews || []).map((r: any) => ({
    id: r.id,
    business_id: r.business_id,
    user_id: r.user_id,
    user_name: r.user_name || "Usuário",
    rating: r.rating,
    comment: r.comment,
    created_at: r.created_at,
  })) as Review[];

  const { data: linkedEventsRows } = await supabase
    .from("events")
    .select(PUBLIC_EVENT_SELECT)
    .eq("business_id", biz.id)
    .eq("status", "published");

  biz.events = mergeBusinessEvents(biz.events, (linkedEventsRows || []) as CommunityEvent[]);

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(await getFollowLinksBusinessIds());
  const [enrichedBiz] = await attachLocationDisplayNames([biz]);
  return toFrontend(enrichedBiz, undefined, { allowFollowExternalLinks: followLinksBusinessIds.has(biz.id) });
}

export async function getBusinessByShortSlug(slug: string): Promise<BusinessFrontend | null> {
  const normalizedSlug = (slug || "").trim().toLowerCase();
  if (!normalizedSlug) return null;

  const { data: shortLink, error: shortLinkError } = await supabase
    .from("business_short_links")
    .select("business_id")
    .eq("short_slug", normalizedSlug)
    .maybeSingle();
  if (shortLinkError) throw shortLinkError;

  let linkedBusinessId = shortLink?.business_id as string | undefined;
  if (!linkedBusinessId) {
    const { data: historicalLink, error: historyError } = await supabase
      .from("business_short_link_history")
      .select("business_id")
      .eq("old_short_slug", normalizedSlug)
      .maybeSingle();
    if (historyError) throw historyError;
    linkedBusinessId = historicalLink?.business_id as string | undefined;
  }

  let data: Business | null = null;
  if (linkedBusinessId) {
    const { data: linkedBusiness, error: linkedBusinessError } = await supabase
      .from("businesses")
      .select(PUBLIC_BUSINESS_DETAIL_SELECT)
      .or("moderation_status.eq.approved,moderation_status.is.null")
      .eq("id", linkedBusinessId)
      .maybeSingle();
    if (linkedBusinessError) throw linkedBusinessError;
    data = (linkedBusiness as unknown as Business | null) ?? null;
  }

  // Fallback para links legados (/go usando businesses.slug antigo)
  if (!data) {
    const { data: legacy, error: legacyError } = await supabase
      .from("businesses")
      .select(PUBLIC_BUSINESS_DETAIL_SELECT)
      .or("moderation_status.eq.approved,moderation_status.is.null")
      .eq("slug", normalizedSlug)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (legacyError) throw legacyError;
    data = (legacy as unknown as Business | null) ?? null;
  }

  if (!data) return null;

  const biz = data as Business;

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(await getFollowLinksBusinessIds());
  const [enrichedBiz] = await attachLocationDisplayNames([biz]);
  return toFrontend(enrichedBiz, undefined, { allowFollowExternalLinks: followLinksBusinessIds.has(biz.id) });
}

async function isHistoricalBusinessSlugAvailable(slug: string, excludeBusinessId?: string): Promise<boolean> {
  let query = supabase
    .from("business_slug_history")
    .select("business_id")
    .eq("old_business_slug", slug)
    .limit(1);
  if (excludeBusinessId) {
    query = query.neq("business_id", excludeBusinessId);
  }

  const { data, error } = await query;
  // The migration may not have been applied in a local environment yet.
  if (error) return true;
  if (data && data.length > 0) return false;

  let shortHistoryQuery = supabase
    .from("business_short_link_history")
    .select("business_id")
    .eq("old_short_slug", slug)
    .limit(1);
  if (excludeBusinessId) {
    shortHistoryQuery = shortHistoryQuery.neq("business_id", excludeBusinessId);
  }
  const { data: shortHistory, error: shortHistoryError } = await shortHistoryQuery;
  if (!shortHistoryError && shortHistory && shortHistory.length > 0) return false;

  const { data: tombstones, error: tombstoneError } = await supabase
    .from("business_url_tombstones")
    .select("reserved_slug")
    .eq("reserved_slug", slug)
    .limit(1);
  if (!tombstoneError && tombstones && tombstones.length > 0) return false;

  return true;
}
export async function isBusinessSlugAvailable(
  slug: string,
  excludeBusinessId?: string
): Promise<boolean> {
  const normalizedSlug = slugify((slug || "").trim());
  if (!normalizedSlug) return false;

  // Novo comportamento: verifica disponibilidade do SHORT link (/go/{slug})
  let shortQuery = supabase
    .from("business_short_links")
    .select("business_id")
    .eq("short_slug", normalizedSlug)
    .limit(1);
  if (excludeBusinessId) {
    shortQuery = shortQuery.neq("business_id", excludeBusinessId);
  }
  const { data: shortData, error: shortError } = await shortQuery;
  if (shortError) return false;
  if (shortData && shortData.length > 0) return false;

  // Compatibilidade com legado: evita conflito com slugs antigos na tabela businesses
  let legacyQuery = supabase.from("businesses").select("id").eq("slug", normalizedSlug).limit(1);
  if (excludeBusinessId) {
    legacyQuery = legacyQuery.neq("id", excludeBusinessId);
  }
  const { data: legacyData, error: legacyError } = await legacyQuery;
  if (legacyError || (legacyData && legacyData.length > 0)) return false;
  return isHistoricalBusinessSlugAvailable(normalizedSlug, excludeBusinessId);
}

async function isOfficialBusinessSlugAvailable(slug: string, excludeBusinessId?: string): Promise<boolean> {
  const normalizedSlug = slugify((slug || "").trim());
  if (!normalizedSlug) return false;

  let query = supabase.from("businesses").select("id").eq("slug", normalizedSlug).limit(1);
  if (excludeBusinessId) {
    query = query.neq("id", excludeBusinessId);
  }

  const { data, error } = await query;
  if (error || (data && data.length > 0)) return false;
  return isHistoricalBusinessSlugAvailable(normalizedSlug, excludeBusinessId);
}

async function generateUniqueOfficialBusinessSlug(
  baseText: string,
  excludeBusinessId?: string
): Promise<string> {
  const base = slugify(baseText || "");
  if (!base) return "";

  for (let suffix = 1; suffix <= 5000; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`;
    if (await isOfficialBusinessSlugAvailable(candidate, excludeBusinessId)) {
      return candidate;
    }
  }
  return "";
}

export async function getBusinessShortSlug(businessId: string): Promise<string> {
  if (!businessId) return "";

  const { data } = await supabase
    .from("business_short_links")
    .select("short_slug")
    .eq("business_id", businessId)
    .maybeSingle();

  return (data?.short_slug || "").trim();
}

export async function setBusinessShortSlug(
  businessId: string,
  shortSlug: string | null | undefined
): Promise<boolean> {
  if (!businessId) return false;
  const normalized = slugify((shortSlug || "").trim());
  if (!normalized) return false;

  const { error } = await supabase
    .from("business_short_links")
    .upsert(
      {
        business_id: businessId,
        short_slug: normalized,
      },
      { onConflict: "business_id" }
    );

  return !error;
}

export async function getBusinessesByOwner(ownerId: string): Promise<BusinessFrontend[]> {
  const { data } = await supabase
    .from("businesses")
    .select("*")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });

  if (!data) return [];
  return enrichOwnedBusinessRows(data as Business[], ownerId);
}

async function enrichOwnedBusinessRows(data: Business[], ownerId: string): Promise<BusinessFrontend[]> {
  const { data: profile } = ownerId ? await supabase
    .from("public_profiles")
    .select("name")
    .eq("id", ownerId)
    .maybeSingle() : { data: null };

  const businessIds = (data as Business[]).map((b) => b.id);
  let reviewsByBusinessId = new Map<string, Review[]>();

  if (businessIds.length > 0) {
    const reviews = await fetchInFilterBatches<Review>(
      businessIds,
      (batch) => supabase.from("reviews").select("*").in("business_id", batch).order("created_at", { ascending: false }),
      "owner-business-reviews",
    );

    reviews.sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));

    if (reviews.length > 0) {
      reviewsByBusinessId = reviews.reduce((acc, r) => {
        const review: Review = {
          id: r.id,
          business_id: r.business_id,
          user_id: r.user_id,
          user_name: r.user_name || "Usuário",
          rating: r.rating,
          comment: r.comment,
          created_at: r.created_at,
        };
        const list = acc.get(r.business_id) || [];
        list.push(review);
        acc.set(r.business_id, list);
        return acc;
      }, new Map<string, Review[]>());
    }
  }

  const businessRows = await attachLocationDisplayNames(data as Business[]);
  const linkedEventsRows = await fetchInFilterBatches<CommunityEvent>(
    businessIds,
    (batch) => supabase.from("events").select("*").in("business_id", batch),
    "owner-business-events",
  );

  const linkedEventsByBusinessId = (linkedEventsRows || []).reduce((acc, evt: any) => {
    const key = evt.business_id as string;
    const list = acc.get(key) || [];
    list.push(evt as CommunityEvent);
    acc.set(key, list);
    return acc;
  }, new Map<string, CommunityEvent[]>());

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(await getFollowLinksBusinessIds());

  return businessRows.map((b) => {
    const withReviews: Business = {
      ...b,
      reviews: reviewsByBusinessId.get(b.id) || [],
      events: mergeBusinessEvents(b.events, linkedEventsByBusinessId.get(b.id) || []),
    };
    return toFrontend(withReviews, profile?.name, {
      allowFollowExternalLinks: followLinksBusinessIds.has(b.id),
      includeOwnerDetails: true,
    });
  });
}

export const PROFILE_BUSINESS_PAGE_SIZE = 5;

export async function getProfileBusinessPage(options: {
  ownerId?: string;
  page: number;
  search: string;
}): Promise<{ items: BusinessFrontend[]; total: number }> {
  const { ownerId, page } = options;
  const columns = ownerId ? "*" : "id,name,slug,category_id,logo_url,city,city_slug,state,country,country_code,state_code,moderation_status,created_at,updated_at";
  let query = supabase.from("businesses").select(columns, { count: "exact" });
  query = ownerId
    ? query.eq("owner_id", ownerId)
    : query.or("moderation_status.eq.approved,moderation_status.is.null");
  const search = options.search.trim().replace(/[%,()*"\\]/g, " ").trim();
  if (search) {
    const pattern = `%${search}%`;
    query = query.or(["name", "city", "country", "country_code"].map(field => `${field}.ilike.${pattern}`).join(","));
  }
  const start = (Math.max(1, page) - 1) * PROFILE_BUSINESS_PAGE_SIZE;
  const { data, count, error } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(start, start + PROFILE_BUSINESS_PAGE_SIZE - 1);
  if (error) throw error;
  const rows = (data || []) as unknown as Business[];
  return {
    items: ownerId
      ? (rows.length ? await enrichOwnedBusinessRows(rows, ownerId) : [])
      : rows.map(row => toFrontend(row)),
    total: count || 0,
  };
}

export type BusinessCreationEligibility = {
  allowed: boolean;
  reason?: string;
};

export async function getBusinessCreationEligibility(ownerId: string): Promise<BusinessCreationEligibility> {
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", ownerId)
    .maybeSingle();

  if (profileError) {
    console.error("[getBusinessCreationEligibility] Profile query failed:", profileError);
    return { allowed: false, reason: "Nao foi possivel validar as permissoes da conta." };
  }

  const role = profile?.role || "user";
  if (role === "admin" || role === "editor") {
    return { allowed: true };
  }

  const { data: businesses, error: businessesError } = await supabase
    .from("businesses")
    .select("id, moderation_status")
    .eq("owner_id", ownerId)
    .or("moderation_status.neq.rejected,moderation_status.is.null")
    .limit(1);

  if (businessesError) {
    console.error("[getBusinessCreationEligibility] Business query failed:", businessesError);
    return { allowed: false, reason: "Nao foi possivel verificar seu negocio atual." };
  }

  if ((businesses || []).length > 0) {
    return {
      allowed: false,
      reason: "Sua conta ja possui um negocio ativo. Edite-o pelo perfil ou aguarde a analise.",
    };
  }

  return { allowed: true };
}

export type BusinessLocationResolution = {
  citySlug: string;
  locationId?: string;
  databaseReady: boolean;
};

export async function resolveBusinessLocation(input: {
  city: string;
  countryCode: string;
  stateCode: string;
  cityPlaceId?: string;
  citySlug?: string;
}): Promise<BusinessLocationResolution | null> {
  const city = input.city.trim();
  const countryCode = input.countryCode.trim().toLowerCase();
  const stateCode = input.stateCode.trim().toLowerCase();
  const citySlug = getCanonicalCitySlug(city, countryCode) || input.citySlug?.trim();
  if (!city || !countryCode || !citySlug) return null;

  const { data, error } = await supabase.rpc("upsert_business_location", {
    p_city_place_id: input.cityPlaceId?.trim() || null,
    p_country_code: countryCode,
    p_state_code: stateCode,
    p_official_name: city,
    p_display_name_pt_br: getCityDisplayName(city, countryCode),
    p_city_slug: citySlug,
  });

  if (error || !data) {
    // The business flow remains available until the schema migration is applied.
    console.warn("[resolveBusinessLocation] location registry unavailable", error?.code || "no-data");
    return { citySlug, databaseReady: false };
  }

  const location = Array.isArray(data) ? data[0] : data;
  const locationId = String((location as { id?: string }).id || "");
  return { citySlug, locationId: locationId || undefined, databaseReady: true };
}
export async function resolveCanonicalLocationSlug(
  countryCode: string,
  stateCode: string,
  citySlug: string,
): Promise<string | null> {
  const country = (countryCode || "").trim().toLowerCase();
  const state = (stateCode || "").trim().toLowerCase();
  const slug = slugify(citySlug || "");
  if (!country || !slug) return null;

  const canonicalFromSlug = getCanonicalCitySlug(citySlug, country);
  if (canonicalFromSlug && canonicalFromSlug !== slug) return canonicalFromSlug;

  const { data: canonicalLocation, error: canonicalError } = await supabase
    .from("business_locations")
    .select("city_slug, display_name_pt_br, official_name")
    .eq("country_code", country)
    .eq("state_code", state)
    .eq("city_slug", slug)
    .maybeSingle();

  if (!canonicalError && canonicalLocation?.city_slug) {
    return getCanonicalCitySlug(
      canonicalLocation.display_name_pt_br || canonicalLocation.official_name,
      country,
    ) || String(canonicalLocation.city_slug);
  }

  const { data: alias, error: aliasError } = await supabase
    .from("business_location_slug_aliases")
    .select("location_id")
    .eq("country_code", country)
    .eq("state_code", state)
    .eq("city_slug", slug)
    .maybeSingle();

  if (aliasError || !alias?.location_id) return null;

  const { data: location, error: locationError } = await supabase
    .from("business_locations")
    .select("city_slug, display_name_pt_br, official_name")
    .eq("id", alias.location_id)
    .maybeSingle();

  if (locationError || !location?.city_slug) return null;
  return getCanonicalCitySlug(location.display_name_pt_br || location.official_name, country) || String(location.city_slug);
}

export async function createBusiness(
  ownerId: string,
  data: {
    name: string;
    slug?: string;
    categoryId: string;
    primaryActivity: string;
    primaryActivityCustom?: string;
    description: string;
    heroImage?: string;
    logoUrl?: string;
    street?: string;
    city?: string;
    citySlug?: string;
    locationId?: string;
    state?: string;
    country?: string;
    countryCode?: string;
    stateCode?: string;
    attendanceType?: "presencial" | "online" | "hibrido";
    postalCode?: string;
    lat?: number;
    lng?: number;
    services?: string[];
    serviceItems?: { name: string; description: string; price: string }[];
    phone?: string;
    email?: string;
    website?: string;
    instagram?: string;
    facebook?: string;
    whatsapp?: string;
    menu?: { name: string; description: string; price: string }[];
    menuPdfUrl?: string;
    isBrazilianOwned?: boolean;
    servesPortuguese?: boolean;
    isVeganFriendly?: boolean;
    isVegetarianFriendly?: boolean;
    isGlutenFreeFriendly?: boolean;
    keywords?: string[];
    photos?: string[];
    openingHours?: string[];
    promotions?: { title: string; description: string; code: string; expiresAt: string }[];
    events?: { title: string; description: string; date: string; location: string; isFree: boolean; price: string; flyerUrl?: string; ticketUrl?: string }[];
  }
): Promise<BusinessFrontend | null> {

  if (!data.primaryActivity.trim()) return null;

  const eligibility = await getBusinessCreationEligibility(ownerId);
  if (!eligibility.allowed) {
    console.warn("[createBusiness] Creation blocked:", eligibility.reason);
    return null;
  }

  const officialSlug = await generateUniqueOfficialBusinessSlug(data.name);
  if (!officialSlug) return null;

  const safeShortSlug = slugify(data.slug?.trim() || data.name);
  const shortSlugAvailable = await isBusinessSlugAvailable(safeShortSlug);
  if (!shortSlugAvailable) return null;

  const { data: newBiz, error } = await supabase
    .from("businesses")
    .insert({
      owner_id: ownerId,
      name: data.name,
      slug: officialSlug,
      category_id: getCategoryId(data.categoryId),
      primary_activity: data.primaryActivity || null,
      primary_activity_custom: data.primaryActivityCustom || null,
      description: data.description,
      hero_image: data.heroImage || null,
      logo_url: data.logoUrl || null,
      street: data.street || null,
      city: data.city || null,
      ...(data.citySlug ? { city_slug: data.citySlug } : {}),
      ...(data.locationId ? { location_id: data.locationId } : {}),
      state: data.state || null,
      country: data.country || null,
      country_code: data.countryCode || null,
      state_code: data.stateCode || null,
      attendance_type: data.attendanceType || "presencial",
      postal_code: data.postalCode || null,
      lat: data.lat || 0,
      lng: data.lng || 0,
      services: data.services || [],
      service_items: data.serviceItems || [],
      phone: data.phone || null,
      email: data.email || null,
      website: data.website || null,
      instagram: data.instagram || null,
      facebook: data.facebook || null,
      whatsapp: data.whatsapp || null,
      menu: data.menu || [],
      menu_pdf_url: data.menuPdfUrl || null,
      is_brazilian_owned: !!data.isBrazilianOwned,
      serves_portuguese: !!data.servesPortuguese,
      is_vegan_friendly: !!data.isVeganFriendly,
      is_vegetarian_friendly: !!data.isVegetarianFriendly,
      is_gluten_free_friendly: !!data.isGlutenFreeFriendly,
      keywords: data.keywords || [],
      photos: data.photos || [],
      moderation_status: "pending",
      opening_hours: data.openingHours || [],
      events: data.events || [],
    })
    .select()
    .maybeSingle();

  if (error || !newBiz) {
    console.error("[createBusiness] Supabase error:", error);
    return null;
  }

  const linkedShort = await setBusinessShortSlug((newBiz as Business).id, safeShortSlug);
  if (!linkedShort) {
    console.error("[createBusiness] Failed to bind short slug for business", (newBiz as Business).id);
    return null;
  }

  return toFrontend(newBiz as Business, undefined, { includeOwnerDetails: true });
}

export async function updateBusiness(
  id: string,
  updates: Record<string, unknown>
): Promise<boolean> {
  const normalizedUpdates = { ...updates };
  // Creation time defines when a business joined; profile edits must not move it in recent lists.
  delete normalizedUpdates.created_at;
  delete normalizedUpdates.createdAt;
  const slugValue = typeof normalizedUpdates.slug === "string" ? normalizedUpdates.slug : "";
  const shortSlugValue = typeof normalizedUpdates.shortSlug === "string" ? normalizedUpdates.shortSlug : slugValue;
  const shortSlugCandidate = shortSlugValue.trim() ? shortSlugValue : "";
  delete normalizedUpdates.slug;
  delete normalizedUpdates.shortSlug;

  if (shortSlugCandidate) {
    const shortAvailable = await isBusinessSlugAvailable(shortSlugCandidate, id);
    if (!shortAvailable) return false;
  }

  const nextName = typeof normalizedUpdates.name === "string" ? normalizedUpdates.name.trim() : null;
  if (nextName !== null) {
    const { data: currentBusiness, error: currentBusinessError } = await supabase
      .from("businesses")
      .select("name")
      .eq("id", id)
      .maybeSingle();

    if (currentBusinessError || !currentBusiness) {
      console.error("[updateBusiness] Could not read current business name before updating its canonical URL:", currentBusinessError);
      return false;
    }

    if ((currentBusiness.name || "").trim() !== nextName) {
      const canonicalSlug = await generateUniqueOfficialBusinessSlug(nextName, id);
      if (!canonicalSlug) return false;
      normalizedUpdates.slug = canonicalSlug;
    }
  }

  // Mapear camelCase para snake_case (colunas do banco)
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(normalizedUpdates)) {
    if (key === "categoryId" || key === "category") {
      mapped["category_id"] = getCategoryId(String(value || ""));
      continue;
    }
    const snakeKey = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    mapped[snakeKey] = value;
  }
  const { error } = await supabase
    .from("businesses")
    .update(mapped)
    .eq("id", id);
  if (error) {
    console.error("[updateBusiness] Supabase error code:", error.code, "message:", error.message, "details:", error.details, "hint:", error.hint);
  }
  if (error) return false;

  if (shortSlugCandidate) {
    const shortUpdated = await setBusinessShortSlug(id, shortSlugCandidate);
    if (!shortUpdated) return false;
  }

  return true;
}

export async function deleteBusiness(id: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("businesses")
    .delete()
    .eq("id", id)
    .select("id");

  if (error) {
    console.error("[deleteBusiness] Erro ao remover negócio:", error);
    return false;
  }

  // DELETE pode não retornar erro quando a RLS não encontra uma linha elegível.
  // Só confirmamos a remoção quando o próprio registro foi devolvido pelo banco.
  return Array.isArray(data) && data.some((row) => row.id === id);
}

export async function getPendingBusinessesForAdmin(): Promise<BusinessFrontend[]> {
  const { data } = await supabase
    .from("businesses")
    .select("*")
    .eq("moderation_status", "pending")
    .order("created_at", { ascending: false });

  if (!data) return [];

  const ownerIds = [...new Set((data as Business[]).map((b) => b.owner_id))];
  const profiles = await fetchInFilterBatches<{ id: string; name: string }>(
    ownerIds,
    (batch) => supabase.from("public_profiles").select("id, name").in("id", batch),
    "pending-business-profiles",
  );

  const ownerNames = new Map(
    (profiles || []).map((p: { id: string; name: string }) => [p.id, p.name])
  );

  const followLinksBusinessIds = buildFollowLinksBusinessIdSet(await getFollowLinksBusinessIds());
  const enrichedBusinessRows = await attachLocationDisplayNames(data as Business[]);
  return enrichedBusinessRows.map((b) =>
    toFrontend(b, ownerNames.get(b.owner_id), {
      allowFollowExternalLinks: followLinksBusinessIds.has(b.id),
      includeOwnerDetails: true,
    })
  );
}

export async function setBusinessModerationStatus(
  businessId: string,
  status: "approved" | "rejected",
  reviewerId: string
): Promise<boolean> {
  const { error } = await supabase
    .from("businesses")
    .update({
      moderation_status: status,
      moderation_reviewed_by: reviewerId,
      moderation_reviewed_at: new Date().toISOString(),
    })
    .eq("id", businessId);

  if (error) {
    console.error("[setBusinessModerationStatus]", error);
  }
  return !error;
}

export async function addReview(
  businessId: string,
  review: {
    userId: string | null;
    userName: string;
    rating: 1 | 2 | 3 | 4 | 5;
    comment: string;
  }
): Promise<boolean> {
  if (review.userId) {
    const { data: existing } = await supabase
      .from("reviews")
      .select("id")
      .eq("business_id", businessId)
      .eq("user_id", review.userId)
      .maybeSingle();

    if (existing) {
      return false;
    }
  }

  const { error } = await supabase
    .from("reviews")
    .insert({
      business_id: businessId,
      user_id: review.userId,
      user_name: review.userName,
      rating: review.rating,
      comment: review.comment,
    });

  return !error;
}

export async function updateReview(
  reviewId: string,
  updates: { rating?: 1 | 2 | 3 | 4 | 5; comment?: string }
): Promise<boolean> {
  const { error } = await supabase
    .from("reviews")
    .update(updates)
    .eq("id", reviewId);

  return !error;
}

export async function deleteReview(reviewId: string): Promise<boolean> {
  const { error } = await supabase
    .from("reviews")
    .delete()
    .eq("id", reviewId);

  return !error;
}

export async function getReviewsByUser(userId: string): Promise<(Review & { businessName: string; businessSlug: string })[]> {
  const { data } = await supabase
    .from("reviews")
    .select(`
      *,
      business:businesses(name, slug, country_code, state_code, city, city_slug)
    `)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (!data) return [];

  return data.map((r: any) => ({
    id: r.id,
    business_id: r.business_id,
    user_id: r.user_id,
    user_name: r.user_name || "Usuário",
    rating: r.rating,
    comment: r.comment,
    created_at: r.created_at,
    businessName: r.business?.name || "Negócio",
    businessSlug:
      r.business?.country_code && r.business?.state_code && r.business?.city
        ? `/${r.business?.country_code}/${r.business?.state_code}/${getCanonicalCitySlug(r.business?.city, r.business?.country_code) || r.business?.city_slug}/${r.business?.slug}`
        : `/go/${r.business?.slug}`,
  })) as any[];
}

export function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // Remove acentos
    .replace(/\s+/g, "-")           // Substitui espaços por -
    .replace(/[^\w-]+/g, "")        // Remove caracteres nao-alfanuméricos
    .replace(/--+/g, "-")           // Remove hifens duplicados
    .replace(/^-+/, "")             // Remove hifens no início
    .replace(/-+$/, "");            // Remove hifens no final
}

type BusinessUrlInput = Pick<BusinessFrontend, "slug"> & {
  address: Pick<BusinessFrontend["address"], "countryCode" | "stateCode" | "city" | "citySlug">;
};

export function buildBusinessUrl(biz: BusinessUrlInput): string {
  const countryCode = (biz.address.countryCode || "").toLowerCase();
  const stateSlug = (biz.address.stateCode || "").toLowerCase();
  // Stored slugs can contain legacy location variants. The city label is canonical.
  const citySlug = getCanonicalCitySlug(biz.address.city, biz.address.countryCode) || biz.address.citySlug;

  // Regra única para todos os negócios:
  // prioriza URL completa /pais/estado/cidade/slug, com fallback para dados legados incompletos.
  if (countryCode && stateSlug && citySlug) {
    return `/${countryCode}/${stateSlug}/${citySlug}/${biz.slug}`;
  }
  if (countryCode) {
    return `/${countryCode}/${biz.slug}`;
  }
  return `/go/${biz.slug}`;
}

export async function getPublicBusinessPathsByIds(businessIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(businessIds.filter(Boolean))];
  if (ids.length === 0) return new Map();

  const { data, error } = await supabase
    .from("businesses")
    .select("id,slug,country_code,state_code,city,city_slug")
    .in("id", ids)
    .or("moderation_status.eq.approved,moderation_status.is.null");

  if (error) {
    console.error("[getPublicBusinessPathsByIds] Erro ao carregar caminhos publicos dos negocios:", error);
    return new Map();
  }

  return new Map((data || []).map((business) => [business.id, buildBusinessUrl({
    slug: business.slug,
    address: {
      countryCode: business.country_code || "",
      stateCode: business.state_code || "",
      city: business.city || "",
      citySlug: business.city_slug || "",
    },
  })]));
}

const COUNTRY_DISPLAY_NAMES_PT_BR =
  typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["pt-BR"], { type: "region" })
    : null;

export function getStateDisplayName(
  countryCode: string,
  stateCode: string,
  fallbackState = ""
): string {
  const normalizedCountry = (countryCode || "").trim().toLowerCase();
  const normalizedState = (stateCode || "").trim().toLowerCase();
  const mapped = COUNTRIES[normalizedCountry]?.states[normalizedState];
  if (mapped) return mapped;

  const fallback = (fallbackState || "").trim();
  return fallback || (stateCode || "").trim().toUpperCase();
}
function isCodeLikeStateLabel(value: string, stateCode: string): boolean {
  const label = (value || "").trim();
  const code = (stateCode || "").trim();
  if (!label || !code) return false;
  return label.toLowerCase() === code.toLowerCase();
}

function pickBetterStateLabel(current: string, candidate: string, stateCode: string): string {
  const currentLabel = (current || "").trim();
  const candidateLabel = (candidate || "").trim();
  if (!candidateLabel) return currentLabel;
  if (!currentLabel) return candidateLabel;

  const currentCodeLike = isCodeLikeStateLabel(currentLabel, stateCode);
  const candidateCodeLike = isCodeLikeStateLabel(candidateLabel, stateCode);

  if (currentCodeLike && !candidateCodeLike) return candidateLabel;
  if (!currentCodeLike && candidateCodeLike) return currentLabel;
  if (candidateLabel.length > currentLabel.length && !candidateCodeLike) return candidateLabel;
  return currentLabel;
}

export function getCountryName(code?: string | null): string {
  const raw = (code || "").trim();
  if (!raw) return "";

  const normalized = raw.toLowerCase();
  if (!/^[a-z]{2,3}$/.test(normalized)) {
    return raw;
  }

  const intlName = COUNTRY_DISPLAY_NAMES_PT_BR?.of(normalized.toUpperCase());
  if (intlName) return intlName;

  return COUNTRIES[normalized]?.name || raw;
}

function normalizeCityKey(value: string): string {
  return (value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function hasDiacritics(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 127) return true;
  }
  return false;
}

export type AvailableLocation = {
  countryCode: string;
  countryName: string;
  states: { code: string; name: string; cities: string[] }[];
};

export async function getAvailableLocations(): Promise<AvailableLocation[]> {
  const { data } = await supabase
    .from("businesses")
    .select("country_code, state_code, state, city")
    .or("moderation_status.eq.approved,moderation_status.is.null");

  if (!data) return [];

  const locations: any[] = [];

  data.forEach((item) => {
    const countryCode = String(item.country_code || "").toLowerCase().trim();
    const stateCode = String(item.state_code || "").toLowerCase().trim();
    const stateName = String(item.state || "").trim();
    const city = String(item.city || "").trim();
    if (!countryCode || !stateCode || !city) return;

    let country = locations.find((l) => l.countryCode === countryCode);
    if (!country) {
      country = {
        countryCode,
        countryName: getCountryName(countryCode),
        states: [],
      };
      locations.push(country);
    }

    let state = country.states.find((s: any) => s.code === stateCode);
    const resolvedStateName = getStateDisplayName(countryCode, stateCode, stateName);
    if (!state) {
      state = {
        code: stateCode,
        name: resolvedStateName,
        cities: [],
        cityMap: {} as Record<string, string>,
      };
      country.states.push(state);
    } else {
      state.name = pickBetterStateLabel(state.name, resolvedStateName, stateCode);
    }

    const cityKey = normalizeCityKey(city);
    if (!cityKey) return;

    const existing = state.cityMap[cityKey];
    if (!existing) {
      state.cityMap[cityKey] = city;
      state.cities.push(city);
      return;
    }

    // Se houver duplicata sem/ com acento (ex: Montreal/Montréal), prefere a versão com acento.
    if (!hasDiacritics(existing) && hasDiacritics(city)) {
      state.cityMap[cityKey] = city;
      const idx = state.cities.indexOf(existing);
      if (idx >= 0) state.cities[idx] = city;
    }
  });

  return locations.map((country) => ({
    ...country,
    states: country.states.map((state: any) => ({
      code: state.code,
      name: state.name,
      cities: state.cities,
    })),
  }));
}

export function getStateName(countryCode: string, stateCode: string): string {
  if (!countryCode || !stateCode) return stateCode || "";
  return COUNTRIES[countryCode.toLowerCase()]?.states[stateCode.toLowerCase()] || stateCode;
}

export async function getSearchSuggestions(): Promise<string[]> {
  const { data } = await supabase
    .from("businesses")
    .select("name, keywords, services, city, menu, is_vegan_friendly, is_vegetarian_friendly, is_gluten_free_friendly")
    .or("moderation_status.eq.approved,moderation_status.is.null");

  if (!data) return [];

  const terms = new Map<string, number>();
  const STOP_WORDS = new Set([
    "un", "und", "unid", "unidade", "unidades",
    "kg", "g", "gr", "grama", "gramas",
    "ml", "l", "lt", "litro", "litros",
    "porcao", "porcoes", "porção", "porções",
    "combo", "kit",
  ]);

  const addRelevantTokens = (raw: string) => {
    if (!raw) return;
    const cleaned = raw
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\p{L}\p{N}\s]/gu, " ");

    const tokens = cleaned
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .filter((t) => !/\d/.test(t))
      .filter((t) => t.length >= 3)
      .filter((t) => !STOP_WORDS.has(t));

    tokens.forEach((t) => terms.set(t, (terms.get(t) || 0) + 1));
  };

  const addRawTerm = (raw: string) => {
    const normalized = (raw || "").trim();
    if (!normalized) return;
    const words = normalized.split(/\s+/).filter(Boolean);
    const limited = words.slice(0, 5).join(" ").trim();
    if (!limited || limited.length < 2) return;
    if (/\d/.test(limited)) return; // evita "Coxinha 6 Unidades" como sugestão literal
    terms.set(limited, (terms.get(limited) || 0) + 1);
  };

  data.forEach((b: any) => {
    if (b.city) addRawTerm(b.city);
    if (b.keywords && Array.isArray(b.keywords)) {
      b.keywords.forEach((k: string) => {
        addRawTerm(k);
        addRelevantTokens(k);
      });
    }
    if (b.services && Array.isArray(b.services)) {
      b.services.forEach((s: string) => {
        addRawTerm(s);
        addRelevantTokens(s);
      });
    }
    if (b.menu && Array.isArray(b.menu)) {
      b.menu.forEach((item: any) => {
        if (item?.name) {
          addRawTerm(String(item.name));
          addRelevantTokens(String(item.name));
        }
        if (item?.description) {
          addRawTerm(String(item.description));
          addRelevantTokens(String(item.description));
        }
      });
    }
    if (b.is_vegan_friendly) {
      addRawTerm("vegano");
      addRawTerm("vegan");
    }
    if (b.is_vegetarian_friendly) {
      addRawTerm("vegetariano");
      addRawTerm("vegetarian");
    }
    if (b.is_gluten_free_friendly) {
      addRawTerm("sem gluten");
      addRawTerm("gluten free");
    }
  });

  // Retornar por frequência (mais recorrentes primeiro)
  return Array.from(terms.entries())
    .filter(([t]) => t && t.length >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt-BR"))
    .map(([t]) => t);
}
