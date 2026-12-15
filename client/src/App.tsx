import { Switch, Route, useLocation, Redirect } from "wouter";
import { useEffect } from "react";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SolanaProvider } from "@/lib/solana";
import { Header } from "@/components/header";
import { Footer } from "@/components/footer";
import { PAGE_META, DEFAULT_TITLE, normalizePath } from "@shared/page-meta";

// Each public page's own title (shared/page-meta.ts, same as its prerendered HTML); others keep the default
function PageTitle() {
  const [location] = useLocation();

  useEffect(() => {
    const meta = PAGE_META[normalizePath(location)];
    document.title = meta ? meta.title : DEFAULT_TITLE;
  }, [location]);

  return null;
}

function ScrollToTop() {
  const [location] = useLocation();
  
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location]);
  
  return null;
}
import Home from "@/pages/home";
import Dashboard from "@/pages/dashboard";
import ImpactPage from "@/pages/impact";
import MyImpactPage from "@/pages/my-impact";
import PublicProfilePage from "@/pages/public-profile";
import CharityApply from "@/pages/charity-apply";
import AdminCharities from "@/pages/admin-charities";
import CharityTokenApproval from "@/pages/charity-token-approval";
import CharitiesPage from "@/pages/charities";
import HowItWorksPage from "@/pages/how-it-works";
import FeaturesPage from "@/pages/features";
import FoodYogaInternational from "@/pages/food-yoga-international";
import HelpPage from "@/pages/help";
import FAQPage from "@/pages/faq";
import TermsPage from "@/pages/terms";
import PrivacyPage from "@/pages/privacy";
import WidgetBadge from "@/pages/widget-badge";
import WidgetTicker from "@/pages/widget-ticker";
import TokenDetailPage from "@/pages/token-detail";
import CharityPortal from "@/pages/charity-portal";
import CharityLaunchRequest from "@/pages/charity-launch-request";
import VerifyEmailPage from "@/pages/verify-email";
import CharityConfirmX from "@/pages/charity-confirm-x";
import NotFound from "@/pages/not-found";

function MainRouter() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/launch" component={Home} />
      <Route path="/dashboard" component={Dashboard} />
      <Route path="/my-impact" component={MyImpactPage} />
      <Route path="/profile/:wallet" component={PublicProfilePage} />
      <Route path="/impact" component={ImpactPage} />
      <Route path="/charities" component={CharitiesPage} />
      <Route path="/charities/apply" component={CharityApply} />
      <Route path="/charities/:id/confirm-x" component={CharityConfirmX} />
      <Route path="/verify/email/:token" component={VerifyEmailPage} />
      <Route path="/how-it-works" component={HowItWorksPage} />
      <Route path="/features" component={FeaturesPage} />
      <Route path="/help" component={HelpPage} />
      <Route path="/faq" component={FAQPage} />
      <Route path="/terms" component={TermsPage} />
      <Route path="/privacy" component={PrivacyPage} />
      <Route path="/ffl" component={FoodYogaInternational} />
      <Route path="/food-yoga-international" component={FoodYogaInternational} />
      <Route path="/admin/charities" component={AdminCharities} />
      <Route path="/charity/tokens" component={CharityTokenApproval} />
      <Route path="/tokens/:mint" component={TokenDetailPage} />
      <Route path="/token/:mint">{(params) => <Redirect to={`/tokens/${params.mint}`} />}</Route>
      <Route path="/charity-portal/request" component={CharityLaunchRequest} />
      <Route path="/charity-portal" component={CharityPortal} />
      <Route component={NotFound} />
    </Switch>
  );
}

function WidgetRouter() {
  return (
    <Switch>
      <Route path="/widget/badge/:wallet" component={WidgetBadge} />
      <Route path="/widget/ticker/:wallet" component={WidgetTicker} />
    </Switch>
  );
}

function App() {
  const [location] = useLocation();
  const isWidget = location.startsWith('/widget/');

  if (isWidget) {
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WidgetRouter />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SolanaProvider>
          <ScrollToTop />
          <PageTitle />
          <div className="flex min-h-screen flex-col overflow-x-hidden">
            <Header />
            <main className="flex-1">
              <MainRouter />
            </main>
            <Footer />
          </div>
        </SolanaProvider>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
