// Build-time only (script/prerender.ts): renders a public page to HTML so crawlers and AI answer
// engines that don't run JavaScript see its text. Not imported by the browser bundle.
// Same providers and layout as the main app in App.tsx, signed out, with no data loaded.
import { renderToString } from "react-dom/server";
import { Router } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentType } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SolanaProvider } from "@/lib/solana";
import { Header } from "@/components/header";
import { Footer } from "@/components/footer";
import Home from "@/pages/home";
import HowItWorksPage from "@/pages/how-it-works";
import FeaturesPage from "@/pages/features";
import FAQPage from "@/pages/faq";
import CharitiesPage from "@/pages/charities";
import FoodYogaInternational from "@/pages/food-yoga-international";
import TermsPage from "@/pages/terms";
import PrivacyPage from "@/pages/privacy";
import HelpPage from "@/pages/help";

// Every route here needs an entry in shared/page-meta.ts.
const PAGES: Record<string, ComponentType> = {
  "/": Home,
  "/how-it-works": HowItWorksPage,
  "/features": FeaturesPage,
  "/faq": FAQPage,
  "/charities": CharitiesPage,
  "/food-yoga-international": FoodYogaInternational,
  "/terms": TermsPage,
  "/privacy": PrivacyPage,
  "/help": HelpPage,
};

export const PRERENDER_ROUTES = Object.keys(PAGES);

export function render(route: string): string {
  const Page = PAGES[route];
  if (!Page) throw new Error(`no page for ${route}`);
  // Queries never run during renderToString; this only keeps react-query from warning.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, queryFn: () => new Promise<never>(() => {}) } },
  });
  return renderToString(
    <Router ssrPath={route}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <SolanaProvider>
            <div className="flex min-h-screen flex-col overflow-x-hidden">
              <Header />
              <main className="flex-1">
                <Page />
              </main>
              <Footer />
            </div>
          </SolanaProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </Router>,
  );
}
