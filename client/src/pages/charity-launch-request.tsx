import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useAuth } from "@/hooks/use-auth";
import { CoinPreview } from "@/components/coin-preview";
import { queryClient } from "@/lib/queryClient";
import { isValidSolanaPublicKey } from "@shared/solana";
import { sameXHandle } from "@shared/x-handle";
import { AlertCircle, CheckCircle2, Coins, Loader2, Twitter, Wallet, XCircle } from "lucide-react";

interface RequestReview {
  id: string;
  status: "pending" | "approved" | "declined" | "expired" | "launched";
  charityName: string;
  creatorWallet: string;
  creatorXHandle: string | null;
  coin: { name: string; symbol: string; description: string | null; imageUrl: string | null; initialBuyAmount: string };
  split: { intro: string; lines: { label: string; percent: string }[]; deployerNote: string };
  handleOnFile: string | null;
  currentRecipient: { type: "wallet" | "twitter"; value: string } | null;
  expiresAt: string;
  decisionNote: string | null;
}

// Opened from the permission email: the charity approves or declines a coin BEFORE it is launched
export default function CharityLaunchRequest() {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const { user, isLoading: authLoading } = useAuth();
  const [recipientType, setRecipientType] = useState<"wallet" | "twitter">("wallet");
  const [wallet, setWallet] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const { data: request, isLoading, error } = useQuery<RequestReview>({
    queryKey: ["/api/launch-requests/review/details", token],
    queryFn: async () => {
      const res = await fetch(`/api/launch-requests/review/details?token=${encodeURIComponent(token)}`);
      if (!res.ok) throw new Error("This link isn't valid.");
      return res.json();
    },
    enabled: !!token,
    retry: false,
  });

  const returnTo = window.location.pathname + window.location.search;
  const signIn = () => { window.location.href = `/api/login/force?returnTo=${encodeURIComponent(returnTo)}`; };
  const switchAccount = () => {
    window.location.href = `/api/logout?returnTo=${encodeURIComponent(`/api/login/force?returnTo=${encodeURIComponent(returnTo)}`)}`;
  };

  const decide = async (action: "approve" | "decline") => {
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`/api/launch-requests/review/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          token,
          note: note.trim() || undefined,
          ...(action === "approve" ? { recipientType, walletAddress: recipientType === "wallet" ? wallet.trim() : undefined } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      setResult({
        ok: res.ok,
        message: res.ok
          ? action === "approve"
            ? "Approved. The creator can now launch the coin, and your organization is listed on GoodBags."
            : "Declined. The creator has been told."
          : body.error || "Something went wrong. Please try again.",
      });
      if (res.ok) queryClient.invalidateQueries({ queryKey: ["/api/launch-requests/review/details", token] });
    } catch {
      setResult({ ok: false, message: "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  const signedInAs = user?.twitterUsername ?? null;
  const handleMatches = !!signedInAs && (!request?.handleOnFile || sameXHandle(signedInAs, request.handleOnFile));
  const walletError = recipientType === "wallet" && wallet.trim() && !isValidSolanaPublicKey(wallet.trim()) ? "That isn't a valid Solana wallet address" : null;
  const canApprove = recipientType === "wallet" ? isValidSolanaPublicKey(wallet.trim()) : handleMatches;

  return (
    <div className="container max-w-2xl mx-auto py-12 px-4">
      <Card data-testid="card-launch-request">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Coins className="h-5 w-5 text-primary" /> Permission request</CardTitle>
          <CardDescription>
            {request ? `A creator would like to launch a charity coin for ${request.charityName}. Nothing is launched unless you approve.` : "Review a coin before it is launched for your organization."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {isLoading || authLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
          ) : error || !request ? (
            <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertDescription>This link isn't valid.</AlertDescription></Alert>
          ) : (
            <>
              <CoinPreview imageUrl={request.coin.imageUrl} name={request.coin.name} symbol={request.coin.symbol} />
              <div className="rounded-lg border p-4 space-y-1 text-sm" data-testid="section-request-coin">
                <p><span className="text-muted-foreground">Coin:</span> <strong>{request.coin.name}</strong> ({request.coin.symbol})</p>
                {request.coin.description && <p><span className="text-muted-foreground">Description:</span> {request.coin.description}</p>}
                <p><span className="text-muted-foreground">Creator's initial buy:</span> {request.coin.initialBuyAmount} SOL</p>
                <p className="break-all">
                  <span className="text-muted-foreground">Requested by:</span> {request.creatorXHandle ? `@${request.creatorXHandle}, ` : ""}wallet {request.creatorWallet}
                </p>
              </div>

              <div className="rounded-lg border p-4 space-y-2 text-sm" data-testid="section-request-split">
                <p className="text-xs text-muted-foreground">This is the split the creator sees on the launch form. {request.split.intro}</p>
                {request.split.lines.map((line) => (
                  <div key={line.label} className="flex justify-between"><span className="text-muted-foreground">{line.label}</span><span className="font-medium">{line.percent}</span></div>
                ))}
                <p className="text-xs text-muted-foreground">{request.split.deployerNote}</p>
              </div>

              {request.status !== "pending" ? (
                <Alert data-testid="text-request-status">
                  {request.status === "approved" || request.status === "launched" ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                  <AlertDescription>
                    {request.status === "expired" ? "This request has expired." : `This request was ${request.status}.`}
                    {request.decisionNote && ` Note: ${request.decisionNote}`}
                  </AlertDescription>
                </Alert>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label>How does your organization receive its share?</Label>
                    {request.currentRecipient && (
                      <p className="text-xs text-muted-foreground">
                        Your organization is already set up to receive fees at {request.currentRecipient.type === "twitter" ? `@${request.currentRecipient.value}` : request.currentRecipient.value}. Approve with that.
                      </p>
                    )}
                    <RadioGroup value={recipientType} onValueChange={(v) => setRecipientType(v as "wallet" | "twitter")} className="space-y-2">
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="wallet" id="recipient-wallet" data-testid="radio-recipient-wallet" />
                        <Label htmlFor="recipient-wallet" className="flex items-center gap-1 font-normal"><Wallet className="h-4 w-4" /> A Solana wallet</Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <RadioGroupItem value="twitter" id="recipient-x" data-testid="radio-recipient-x" />
                        <Label htmlFor="recipient-x" className="flex items-center gap-1 font-normal"><Twitter className="h-4 w-4" /> Our X account (claimed on Bags.fm)</Label>
                      </div>
                    </RadioGroup>
                  </div>

                  {recipientType === "wallet" ? (
                    <div className="space-y-1">
                      <Input value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="Your organization's Solana wallet address" data-testid="input-recipient-wallet" />
                      {walletError && <p className="text-sm text-destructive">{walletError}</p>}
                    </div>
                  ) : !signedInAs ? (
                    <Button variant="outline" className="w-full" onClick={signIn} data-testid="button-sign-in-x">
                      Sign in with {request.handleOnFile ? `@${request.handleOnFile}` : "your organization's X account"}
                    </Button>
                  ) : handleMatches ? (
                    <p className="text-sm flex items-center gap-1" data-testid="text-x-signed-in">
                      <CheckCircle2 className="h-4 w-4 text-green-500" /> Signed in as @{signedInAs}. Your share will be claimable by this X account on Bags.fm.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-sm">
                        You're signed in as <strong>@{signedInAs}</strong>, but this charity's X account is <strong>@{request.handleOnFile}</strong>.
                      </p>
                      <Button variant="outline" className="w-full" onClick={switchAccount} data-testid="button-switch-x-account">Sign in with a different X account</Button>
                    </div>
                  )}

                  <div className="space-y-1">
                    <Label htmlFor="request-note" className="text-xs">Note for the creator (optional)</Label>
                    <Textarea id="request-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="resize-none" data-testid="input-request-note" />
                  </div>

                  <div className="flex gap-3">
                    <Button className="flex-1" onClick={() => decide("approve")} disabled={busy || !canApprove} data-testid="button-approve-request">
                      {busy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Approve
                    </Button>
                    <Button variant="outline" onClick={() => decide("decline")} disabled={busy} data-testid="button-decline-request">Decline</Button>
                  </div>
                  <p className="text-xs text-muted-foreground">This request expires on {new Date(request.expiresAt).toLocaleDateString()}.</p>
                </div>
              )}
            </>
          )}
          {result && (
            <Alert variant={result.ok ? undefined : "destructive"} data-testid="text-request-decision">
              {result.ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
              <AlertDescription>{result.message}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
