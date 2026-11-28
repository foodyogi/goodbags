import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useAuth } from "@/hooks/use-auth";
import { queryClient } from "@/lib/queryClient";
import { sameXHandle } from "@shared/x-handle";
import { AlertCircle, CheckCircle2, Loader2, Shield, Twitter, XCircle } from "lucide-react";

interface CharityStatus {
  id: string;
  name: string;
  status: string;
  emailVerified: boolean;
  approved: boolean;
  payoutMethod: string;
  twitterHandle: string | null;
  xHandleVerified: boolean;
  onboarded: boolean;
  mergedInto?: string;
}

// Status page where a charity confirms its X handle by signing in with that X account.
// Linked from the application, the verification email and this page's own URL.
export default function CharityConfirmX() {
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const returnTo = `/charities/${id}/confirm-x`;

  const { data: charity, isLoading, error } = useQuery<CharityStatus>({
    queryKey: ["/api/charities", id, "status"],
    queryFn: async () => {
      const res = await fetch(`/api/charities/${encodeURIComponent(id ?? "")}/status`);
      if (!res.ok) throw new Error("We couldn't find this charity application.");
      return res.json();
    },
    enabled: !!id,
  });

  // A merged application continues on the directory listing it was merged into
  useEffect(() => {
    if (charity?.mergedInto) navigate(`/charities/${charity.mergedInto}/confirm-x`, { replace: true });
  }, [charity?.mergedInto, navigate]);

  const signIn = () => {
    // Forced X login so X lets the charity pick the right account
    window.location.href = `/api/login/force?returnTo=${encodeURIComponent(returnTo)}`;
  };
  const switchAccount = () => {
    window.location.href = `/api/logout?returnTo=${encodeURIComponent(`/api/login/force?returnTo=${encodeURIComponent(returnTo)}`)}`;
  };

  const confirm = async () => {
    setConfirming(true);
    setResult(null);
    try {
      const res = await fetch(`/api/charities/${encodeURIComponent(id ?? "")}/confirm-x`, { method: "POST", credentials: "include" });
      const body = await res.json().catch(() => ({}));
      setResult({ ok: res.ok, message: res.ok ? "X account confirmed." : body.error || "Something went wrong. Please try again." });
      if (res.ok) queryClient.invalidateQueries({ queryKey: ["/api/charities", id, "status"] });
    } catch {
      setResult({ ok: false, message: "Something went wrong. Please try again." });
    } finally {
      setConfirming(false);
    }
  };

  const handle = charity?.twitterHandle?.replace(/^@/, "") ?? "";
  const signedInAs = user?.twitterUsername ?? null;
  const matches = !!signedInAs && sameXHandle(signedInAs, handle);

  return (
    <div className="container max-w-xl mx-auto py-16 px-4">
      <Card data-testid="card-confirm-x">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
            <Twitter className="h-8 w-8 text-primary" />
          </div>
          <CardTitle>Confirm your X account</CardTitle>
          <CardDescription>
            {charity ? charity.name : "Sign in with your organization's X account to confirm it."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading || authLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
          ) : error || !charity ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>We couldn't find this charity application.</AlertDescription>
            </Alert>
          ) : charity.payoutMethod !== "twitter" || !handle ? (
            <Alert>
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>This charity is paid to its Solana wallet, so there is no X account to confirm.</AlertDescription>
            </Alert>
          ) : charity.xHandleVerified ? (
            <div className="space-y-3" data-testid="status-x-confirmed">
              <div className="flex items-center gap-3 p-3 bg-green-500/10 rounded-lg border border-green-500/20">
                <CheckCircle2 className="h-5 w-5 text-green-500 shrink-0" />
                <p className="font-medium text-green-700 dark:text-green-400">X account confirmed: @{handle}</p>
              </div>
              <p className="text-sm text-muted-foreground flex items-center gap-2">
                <Shield className="h-4 w-4 shrink-0" />
                {charity.onboarded
                  ? "Your charity is onboarded. Coins can now be launched for it."
                  : "Your application is pending admin review. You'll receive an email when it's approved."}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground" data-testid="status-x-not-confirmed">
                X handle entered, not confirmed yet: <strong>@{handle}</strong>. Sign in with this X account to confirm it belongs to your organization.
              </p>
              {!signedInAs ? (
                <Button className="w-full" onClick={signIn} data-testid="button-sign-in-x">
                  Sign in with @{handle}
                </Button>
              ) : matches ? (
                <Button className="w-full" onClick={confirm} disabled={confirming} data-testid="button-confirm-x">
                  {confirming && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Confirm @{handle}
                </Button>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center gap-3 p-3 bg-destructive/10 rounded-lg border border-destructive/20">
                    <XCircle className="h-5 w-5 text-destructive shrink-0" />
                    <p className="text-sm">
                      You're signed in as <strong>@{signedInAs}</strong>, but this charity's X account is <strong>@{handle}</strong>.
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    On mobile, X uses the account signed in to the X app: switch to @{handle} there first.
                  </p>
                  <Button variant="outline" className="w-full" onClick={switchAccount} data-testid="button-switch-x-account">
                    Sign in with a different X account
                  </Button>
                </div>
              )}
              {charity.payoutMethod === "twitter" && (
                <p className="text-xs text-muted-foreground">
                  Wrong handle? Reply to your verification email or contact GoodBags, and we'll correct it.
                </p>
              )}
            </div>
          )}
          {result && (
            <Alert variant={result.ok ? undefined : "destructive"} data-testid="text-confirm-x-result">
              {result.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
              <AlertDescription>{result.message}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
