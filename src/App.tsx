import { BrowserRouter, Navigate, Route, Routes, StaticRouter, useLocation, useNavigate } from "react-router-dom";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/contexts/AuthContext";
import { MarketplaceChatProvider } from "@/contexts/MarketplaceChatContext";
import MarketplaceChatPopup from "@/components/MarketplaceChatPopup";
import { useAuth } from "@/contexts/AuthContext";
import { setCanonical, setRobots, setSeoMeta, upsertMetaTag } from "@/lib/seo";
import { getStaticPageMeta } from "@/lib/seo/staticPageMeta";
import { getInternalSearchCanonicalPath, getInternalSearchRobots, getRouteRobots } from "@/lib/seo/searchIndexing";
import type { BusinessFrontend, CommunityEvent } from "@/types/database";
import type { HomePublicSnapshot } from "@/lib/homeSnapshot";
import type { DirectoryPageSnapshot } from "@/lib/directorySnapshot";
import type { PublicSearchPageSnapshot } from "@/lib/search/publicSearchPage";
import type { MarketplaceSnapshot } from "@/lib/marketplaceSnapshot";
import BusinessPageRoute from "@/pages/BusinessPageRoute";
import GoogleAnalytics from "@/components/GoogleAnalytics";
import SiteHeader from "@/components/SiteHeader";
import { SearchLocationProvider } from "@/contexts/SearchLocationContext";
import {
  AboutPage,
  BusinessDirectoryPage,
  BusinessShortLink,
  BusinessWizardPage,
  ContactPage,
  EventPage,
  HomeV2,
  Login,
  MarketplaceBusinessSellerPage,
  MarketplaceCreatePage,
  MarketplaceEditPage,
  MarketplaceListingPage,
  MarketplacePage,
  MarketplaceSellerPage,
  NotFound,
  PrivacyPage,
  Register,
  ResetPassword,
  SearchResults,
  TermsPage,
  UserProfile,
  VerifiedBusinessInfo,
} from "@/appRouteModules";

function RouteLoading() {
  return <div className="min-h-[40vh]" aria-busy="true" aria-label="Carregando página" />;
}

const VercelAnalytics = lazy(async () => {
  const module = await import("@vercel/analytics/react");
  return { default: module.Analytics };
});

function DeferredAnalytics() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setEnabled(true), 2500);
    return () => window.clearTimeout(timer);
  }, []);

  return enabled ? (
    <Suspense fallback={null}>
      <VercelAnalytics />
    </Suspense>
  ) : null;
}
function ScrollToTop() {
  const { pathname, search } = useLocation();

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [pathname, search]);

  return null;
}

function SearchAlias() {
  const { search, hash } = useLocation();
  return <Navigate to={`/buscar${search}${hash}`} replace />;
}

function PasswordRecoveryRedirect() {
  const { isPasswordRecovery } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (isPasswordRecovery && pathname !== "/redefinir-senha") {
      navigate(`/redefinir-senha${window.location.hash}`, { replace: true });
      return;
    }

    if (pathname === "/redefinir-senha" || typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (params.get("error") || params.get("error_code") || params.get("error_description")) {
      navigate(`/redefinir-senha${window.location.hash}`, { replace: true });
    }
  }, [isPasswordRecovery, navigate, pathname]);

  return null;
}

function CanonicalManager({ isBusinessPage = false }: { isBusinessPage?: boolean }) {
  const { pathname, search } = useLocation();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const isExperimentalHome = pathname === "/index2";
    const isMarketplacePath = pathname === "/marketplace" || pathname.startsWith("/marketplace/");
    const canonicalPathname = isExperimentalHome ? "/" : isBusinessPage || isMarketplacePath ? pathname : getInternalSearchCanonicalPath(pathname);
    const canonicalSearch = isExperimentalHome || isBusinessPage || isMarketplacePath || getInternalSearchRobots(pathname) ? "" : search;
    const canonicalPath = `${canonicalPathname}${canonicalSearch}`;
    const canonicalUrl = `${window.location.origin}${canonicalPath}`;

    setCanonical(canonicalUrl);
    upsertMetaTag("property", "og:url", canonicalUrl);

    if (document.querySelector("[data-page-not-found='true']")) {
      setRobots("noindex,nofollow,noarchive");
      return;
    }

    setRobots(getRouteRobots(pathname, search));
  }, [isBusinessPage, pathname, search]);

  return null;
}

function RouteMetadataManager() {
  const { pathname } = useLocation();

  useEffect(() => {
    const meta = getStaticPageMeta(pathname);
    if (meta) setSeoMeta(meta.title, meta.description);
  }, [pathname]);

  return null;
}

type AppProps = {
  router?: "browser" | "static";
  location?: string;
  initialBusiness?: BusinessFrontend | null;
  initialSimilarBusinesses?: BusinessFrontend[];
  initialBusinesses?: BusinessFrontend[];
  initialBusinessesAreSearchReady?: boolean;
  initialFeaturedBusinesses?: BusinessFrontend[];
  initialShowFeaturedBusinesses?: boolean;
  initialRecentBusinesses?: BusinessFrontend[];
  initialAvailableLocations?: Array<{
    countryCode: string;
    countryName: string;
    states: { code: string; name: string; cities: string[] }[];
  }>;
  initialSearchSuggestions?: string[];
  initialSearchSynonyms?: Record<string, string[]>;
  initialSearchSnapshot?: PublicSearchPageSnapshot;
  initialHomeSnapshot?: HomePublicSnapshot;
  initialDirectorySnapshot?: DirectoryPageSnapshot;
  initialEvent?: CommunityEvent | null;
  initialMarketplaceSnapshot?: MarketplaceSnapshot;
  initialMarketplaceListing?: import("@/types/database").MarketplaceListing | null;
  initialMarketplaceSeller?: import("@/services/marketplace").MarketplaceSellerPage | null;
  initialMarketplaceBusinessSeller?: import("@/services/marketplace").MarketplaceBusinessSellerPage | null;
  isBusinessPage?: boolean;
};

function AppRouter({ router = "browser", location, children }: AppProps & { children: ReactNode }) {
  if (router === "static") {
    return <StaticRouter location={location || "/"}>{children}</StaticRouter>;
  }

  return <BrowserRouter>{children}</BrowserRouter>;
}

const EMPTY_INITIAL_BUSINESSES: BusinessFrontend[] = [];
const EMPTY_INITIAL_LOCATIONS: NonNullable<AppProps["initialAvailableLocations"]> = [];

export default function App({
  router = "browser",
  location,
  initialBusiness = null,
  initialSimilarBusinesses = [],
  initialBusinesses = EMPTY_INITIAL_BUSINESSES,
  initialBusinessesAreSearchReady = false,
  initialFeaturedBusinesses = [],
  initialShowFeaturedBusinesses = true,
  initialRecentBusinesses = [],
  initialAvailableLocations = EMPTY_INITIAL_LOCATIONS,
  initialSearchSuggestions = [],
  initialSearchSynonyms,
  initialSearchSnapshot,
  initialHomeSnapshot,
  initialDirectorySnapshot,
  initialEvent = null,
  initialMarketplaceSnapshot,
  initialMarketplaceListing = null,
  initialMarketplaceSeller = null,
  initialMarketplaceBusinessSeller = null,
  isBusinessPage = false,
}: AppProps = {}) {
  return (
    <AuthProvider>
      <MarketplaceChatProvider>
      <AppRouter router={router} location={location}>
        <SearchLocationProvider>
          <ScrollToTop />
          <PasswordRecoveryRedirect />
          <CanonicalManager isBusinessPage={isBusinessPage} />
          <RouteMetadataManager />
          <GoogleAnalytics />
          <SiteHeader
            initialAvailableLocations={initialAvailableLocations}
            initialSearchSuggestions={initialSearchSuggestions}
          />
          <div className="pt-[var(--site-header-height)]">
          <Suspense fallback={<RouteLoading />}>
          <Routes>
          <Route
            path="/"
            element={
              <HomeV2
                initialFeaturedBusinesses={initialFeaturedBusinesses}
                initialShowFeaturedBusinesses={initialShowFeaturedBusinesses}
                initialRecentBusinesses={initialRecentBusinesses}
                initialAvailableLocations={initialAvailableLocations}
                initialSearchSuggestions={initialSearchSuggestions}
                initialHomeSnapshot={initialHomeSnapshot}
                initialMarketplaceSnapshot={initialMarketplaceSnapshot}
              />
            }
          />
          <Route
            path="/index2"
            element={<Navigate to="/" replace />}
          />
          <Route
            path="/buscar"
            element={
              <SearchResults
                initialBusinesses={initialBusinesses}
                initialBusinessesAreSearchReady={initialBusinessesAreSearchReady}
                initialAvailableLocations={initialAvailableLocations}
                initialSearchSynonyms={initialSearchSynonyms}
                initialSearchSnapshot={initialSearchSnapshot}
              />
            }
          />
          <Route path="/busca" element={<SearchAlias />} />
          <Route path="/negocios" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/negocios/:countryCode" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/negocios/:countryCode/:stateCode" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/negocios/:countryCode/:stateCode/:citySlug/:categorySlug/pagina/:page" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/negocios/:countryCode/:stateCode/:citySlug/:categorySlug" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/negocios/:countryCode/:stateCode/:citySlug" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/negocios/:countryCode/:stateCode/:citySlug/pagina/:page" element={<BusinessDirectoryPage initialDirectorySnapshot={initialDirectorySnapshot} />} />
          <Route path="/cadastro" element={<Register />} />
          <Route path="/entrar" element={<Login />} />
          <Route path="/redefinir-senha" element={<ResetPassword />} />
          <Route path="/perfil" element={<UserProfile />} />
          <Route path="/negocio-verificado" element={<VerifiedBusinessInfo />} />
          <Route path="/sobre" element={<AboutPage />} />
          <Route path="/contato" element={<ContactPage />} />
          <Route path="/privacidade" element={<PrivacyPage />} />
          <Route path="/termos" element={<TermsPage />} />
          <Route path="/eventos" element={<Navigate to="/buscar?eventos=1" replace />} />
          <Route path="/eventos/:eventId" element={<EventPage initialEvent={initialEvent} />} />
          <Route path="/marketplace" element={<MarketplacePage initialSnapshot={initialMarketplaceSnapshot} />} />
          <Route path="/marketplace/novo" element={<MarketplaceCreatePage />} />
          <Route path="/marketplace/editar/:id" element={<MarketplaceEditPage />} />
          <Route path="/marketplace/vendedor/:ownerId" element={<MarketplaceSellerPage initialSeller={initialMarketplaceSeller} />} />
          <Route path="/marketplace/negocio/:businessId" element={<MarketplaceBusinessSellerPage initialBusinessSeller={initialMarketplaceBusinessSeller} />} />
          <Route path="/marketplace/:countryCode/:stateCode/:city/:slug" element={<MarketplaceListingPage initialListing={initialMarketplaceListing} />} />
          <Route path="/negocio/wizard" element={<BusinessWizardPage />} />
          <Route path="/preview/negocio/:businessId" element={<BusinessPageRoute previewMode />} />
          <Route path="/go/:businessSlug" element={<BusinessShortLink />} />
          <Route path="/:countryCode/:stateCode/:city/:businessName" element={<BusinessPageRoute initialBusiness={initialBusiness} initialBusinesses={initialBusinesses} initialSimilarBusinesses={initialSimilarBusinesses} />} />
          <Route path="/:countryCode/:businessName" element={<BusinessPageRoute initialBusiness={initialBusiness} initialBusinesses={initialBusinesses} initialSimilarBusinesses={initialSimilarBusinesses} />} />
          <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
          </div>
        </SearchLocationProvider>
        <MarketplaceChatPopup />
      </AppRouter>
      <Toaster richColors position="top-center" />
      <DeferredAnalytics />
      </MarketplaceChatProvider>
    </AuthProvider>
  );
}
