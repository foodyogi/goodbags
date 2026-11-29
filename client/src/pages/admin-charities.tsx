import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { AdminSearchBar } from "@/components/admin-search-bar";
import { charitySearchFields, filterBySearch, launchRequestSearchFields } from "@/lib/admin-search";
import { 
  Shield, 
  Building2, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  Mail, 
  Wallet, 
  ExternalLink,
  AlertCircle,
  Globe,
  Twitter,
  AlertTriangle,
  Coins,
  Pencil
} from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { type Charity, CHARITY_STATUS } from "@shared/schema";
import type { PublicCharity } from "@shared/public";
import { normalizeXHandle } from "@shared/x-handle";
import { isValidSolanaPublicKey } from "@shared/solana";

interface DuplicateCharity {
  id: string;
  name: string;
  website: string | null;
  twitterHandle: string | null;
  reasons: string[];
  directory: boolean;
  keeps: { twitterHandle: string | null; xHandleVerified: boolean; walletAddress: string | null; payoutMethod: string; onboarded: boolean };
  willCopy: string[];
}

interface DuplicatesResponse {
  duplicates: DuplicateCharity[];
  tokensToMove: number;
  tokens: { id: string; mintAddress: string }[];
}

type EditableCharity = Pick<Charity, "id" | "name" | "twitterHandle" | "walletAddress" | "xHandleVerified">;

interface PendingCharitiesResponse {
  pending: Charity[];
  awaitingApproval: Charity[];
  merged?: { id: string; name: string; mergedInto: string | null; updatedAt: string }[];
  excluded?: { id: string; name: string; tokens: { id: string; mintAddress: string }[] }[];
}

interface AnomalyToken {
  id: string;
  name: string;
  symbol: string;
  mintAddress: string;
  charityBps: number | null;
  buybackBps: number | null;
  creatorBps: number | null;
  bpsSum: number;
  launchedAt: string;
  isTest: boolean;
  anomalyAcknowledgedAt: string | null;
  anomalyNotes: string | null;
}

interface AnomalyTokensResponse {
  anomalies: AnomalyToken[];
  count: number;
}

export default function AdminCharities() {
  const [adminSecret, setAdminSecret] = useState("");
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [editing, setEditing] = useState<EditableCharity | null>(null);
  const [merging, setMerging] = useState<{ charity: Charity; duplicates: DuplicateCharity[] } | null>(null);
  const [mergingApproved, setMergingApproved] = useState<{ charity: PublicCharity; preview: DuplicatesResponse } | null>(null);
  // Search across every list; it stays put when switching tabs
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timeout = setTimeout(() => setQuery(search), 200);
    return () => clearTimeout(timeout);
  }, [search]);
  const { toast } = useToast();

  const { data, isLoading, error, refetch } = useQuery<PendingCharitiesResponse>({
    queryKey: ["/api/admin/charities/pending"],
    queryFn: async () => {
      const res = await fetch("/api/admin/charities/pending", {
        headers: {
          "x-admin-secret": adminSecret,
        },
      });
      if (!res.ok) {
        if (res.status === 401) {
          setIsAuthorized(false);
          throw new Error("Unauthorized");
        }
        throw new Error("Failed to fetch pending charities");
      }
      setIsAuthorized(true);
      return res.json();
    },
    enabled: adminSecret.length > 0,
  });

  const { data: anomalyData, refetch: refetchAnomalies } = useQuery<AnomalyTokensResponse>({
    queryKey: ["/api/admin/tokens/anomalies"],
    queryFn: async () => {
      const res = await fetch("/api/admin/tokens/anomalies", {
        headers: {
          "x-admin-secret": adminSecret,
        },
      });
      if (!res.ok) {
        if (res.status === 401) {
          setIsAuthorized(false);
          throw new Error("Unauthorized");
        }
        throw new Error("Failed to fetch token anomalies");
      }
      return res.json();
    },
    enabled: isAuthorized && adminSecret.length > 0,
  });

  // Approved charities, for editing (the public directory list)
  const { data: approvedCharities } = useQuery<PublicCharity[]>({
    queryKey: ["/api/charities"],
    enabled: isAuthorized,
  });

  const { data: launchRequestData, isLoading: launchRequestsLoading, refetch: refetchLaunchRequests } = useQuery<{ requests: AdminLaunchRequest[] }>({
    queryKey: ["/api/admin/launch-requests"],
    queryFn: async () => {
      const res = await fetch("/api/admin/launch-requests", { headers: { "x-admin-secret": adminSecret } });
      if (!res.ok) throw new Error("Failed to load launch requests");
      return res.json();
    },
    enabled: isAuthorized,
  });

  // The lists as filtered by the search
  const awaitingApproval = filterBySearch(data?.awaitingApproval, charitySearchFields, query);
  const pendingCharities = filterBySearch(data?.pending, charitySearchFields, query);
  const approvedList = filterBySearch(approvedCharities, charitySearchFields, query);
  const mergedList = filterBySearch(data?.merged, (m) => [m.name, m.id, m.mergedInto], query);
  const excludedList = filterBySearch(data?.excluded, (e) => [e.name, e.id], query);
  const launchRequestList = filterBySearch(launchRequestData?.requests, launchRequestSearchFields, query);
  const searchTotal = (data?.awaitingApproval?.length ?? 0) + (data?.pending?.length ?? 0) + (approvedCharities?.length ?? 0)
    + (data?.merged?.length ?? 0) + (data?.excluded?.length ?? 0) + (launchRequestData?.requests?.length ?? 0);
  const searchShown = awaitingApproval.length + pendingCharities.length + approvedList.length
    + mergedList.length + excludedList.length + launchRequestList.length;

  const approveMutation = useMutation({
    mutationFn: async ({ charityId, mergeIntoId, keepSeparate }: { charityId: string; mergeIntoId?: string; keepSeparate?: boolean }) => {
      const res = await fetch(`/api/admin/charities/${charityId}/approve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": adminSecret,
        },
        body: JSON.stringify({ mergeIntoId, keepSeparate }),
      });
      return res.json();
    },
    onSuccess: (data) => {
      if (data.success) {
        setMerging(null);
        toast({
          title: data.mergedInto ? "Charity Merged and Approved" : "Charity Approved",
          description: data.mergedInto ? data.message : "The charity is now active and available for token creators.",
        });
        refetch();
        queryClient.invalidateQueries({ queryKey: ["/api/charities"] });
      } else {
        toast({
          title: "Approval Failed",
          description: data.error || "Something went wrong.",
          variant: "destructive",
        });
      }
    },
  });

  const denyMutation = useMutation({
    mutationFn: async ({ charityId, reason }: { charityId: string; reason?: string }) => {
      const res = await fetch(`/api/admin/charities/${charityId}/deny`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-secret": adminSecret,
        },
        body: JSON.stringify({ reason }),
      });
      return res.json();
    },
    onSuccess: (data) => {
      if (data.success) {
        toast({
          title: "Charity Denied",
          description: "The application has been rejected.",
        });
        refetch();
      } else {
        toast({
          title: "Denial Failed",
          description: data.error || "Something went wrong.",
          variant: "destructive",
        });
      }
    },
  });

  // Show the admin which directory record an approval would merge into before confirming
  const handleApprove = async (charity: Charity) => {
    try {
      const res = await fetch(`/api/admin/charities/${charity.id}/duplicates`, { headers: { "x-admin-secret": adminSecret } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Failed to check for duplicates");
      if (body.duplicates?.length) {
        setMerging({ charity, duplicates: body.duplicates });
      } else {
        approveMutation.mutate({ charityId: charity.id });
      }
    } catch (err) {
      toast({ title: "Approval Failed", description: err instanceof Error ? err.message : "Something went wrong.", variant: "destructive" });
    }
  };

  // Merge an already-approved duplicate: preview the matches first
  const handleMergeApproved = async (charity: PublicCharity) => {
    try {
      const res = await fetch(`/api/admin/charities/${charity.id}/duplicates`, { headers: { "x-admin-secret": adminSecret } });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Failed to check for duplicates");
      if (!body.duplicates?.length) {
        toast({ title: "No matches", description: `No other approved charity matches ${charity.name} by EIN, X handle, website or name.` });
        return;
      }
      setMergingApproved({ charity, preview: body });
    } catch (err) {
      toast({ title: "Merge Failed", description: err instanceof Error ? err.message : "Something went wrong.", variant: "destructive" });
    }
  };

  const handleLogin = () => {
    refetch();
  };

  const getStatusBadge = (charity: Charity) => {
    switch (charity.status) {
      case CHARITY_STATUS.PENDING:
        return <Badge variant="secondary"><Clock className="h-3 w-3 mr-1" /> Pending</Badge>;
      case CHARITY_STATUS.EMAIL_VERIFIED:
        return <Badge variant="outline" className="border-blue-500 text-blue-500"><Mail className="h-3 w-3 mr-1" /> Email Verified</Badge>;
      case CHARITY_STATUS.WALLET_VERIFIED:
        return <Badge variant="outline" className="border-green-500 text-green-500"><Wallet className="h-3 w-3 mr-1" /> Ready for Approval</Badge>;
      case CHARITY_STATUS.APPROVED:
        return <Badge variant="default" className="bg-green-500"><CheckCircle2 className="h-3 w-3 mr-1" /> Approved</Badge>;
      case CHARITY_STATUS.DENIED:
        return <Badge variant="destructive"><XCircle className="h-3 w-3 mr-1" /> Denied</Badge>;
      default:
        return <Badge variant="secondary">{charity.status}</Badge>;
    }
  };

  if (!isAuthorized) {
    return (
      <div className="container mx-auto px-4 py-16">
        <Card className="max-w-md mx-auto">
          <CardHeader>
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
              <Shield className="h-8 w-8 text-primary" />
            </div>
            <CardTitle className="text-center">Admin Access</CardTitle>
            <CardDescription className="text-center">
              Enter the admin secret to manage charity applications.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Input
              type="password"
              placeholder="Admin Secret"
              value={adminSecret}
              onChange={(e) => setAdminSecret(e.target.value)}
              data-testid="input-admin-secret"
            />
            <Button 
              className="w-full" 
              onClick={handleLogin}
              disabled={!adminSecret}
              data-testid="button-admin-login"
            >
              Access Dashboard
            </Button>
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>
                  Invalid admin secret. Please try again.
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold mb-2 flex items-center gap-2">
          <Shield className="h-7 w-7" />
          Charity Management
        </h1>
        <p className="text-muted-foreground">
          Review and approve charity applications
        </p>
      </div>

      <AdminSearchBar value={search} onChange={setSearch} shown={searchShown} total={searchTotal} />

      <Tabs defaultValue="awaiting" className="space-y-4">
        <TabsList>
          <TabsTrigger value="awaiting" data-testid="tab-awaiting-approval">
            Awaiting Approval ({awaitingApproval.length})
          </TabsTrigger>
          <TabsTrigger value="pending" data-testid="tab-pending">
            Pending Verification ({pendingCharities.length})
          </TabsTrigger>
          <TabsTrigger value="approved" data-testid="tab-approved">
            Approved ({approvedList.length})
          </TabsTrigger>
          <TabsTrigger value="launch-requests" data-testid="tab-launch-requests">
            Launch requests ({launchRequestList.length})
          </TabsTrigger>
          <TabsTrigger value="anomalies" data-testid="tab-anomalies">
            <span className="flex items-center gap-1">
              {(anomalyData?.count || 0) > 0 && <AlertTriangle className="h-3 w-3 text-yellow-500" />}
              Fee Anomalies ({anomalyData?.count || 0})
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="awaiting">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-green-500" />
                Ready for Approval
              </CardTitle>
              <CardDescription>
                Review each charity carefully. For X account payouts, click the X profile link to verify the account is legitimate (verified badge or established history).
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="text-center py-8 text-muted-foreground">Loading...</div>
              ) : !awaitingApproval.length ? (
                <div className="text-center py-8 text-muted-foreground">
                  No charities awaiting approval
                </div>
              ) : (
                <ScrollArea className="h-[400px]">
                  <div className="space-y-4">
                    {awaitingApproval.map((charity) => (
                      <CharityCard
                        key={charity.id}
                        charity={charity}
                        onApprove={() => handleApprove(charity)}
                        onDeny={(reason) => denyMutation.mutate({ charityId: charity.id, reason })}
                        onEdit={() => setEditing(charity)}
                        isApproving={approveMutation.isPending}
                        isDenying={denyMutation.isPending}
                        getStatusBadge={getStatusBadge}
                      />
                    ))}
                  </div>
                </ScrollArea>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="pending">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Clock className="h-5 w-5" />
                Pending Verification
              </CardTitle>
              <CardDescription>
                These charities need to complete verification steps
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="text-center py-8 text-muted-foreground">Loading...</div>
              ) : !pendingCharities.length ? (
                <div className="text-center py-8 text-muted-foreground">
                  No pending applications
                </div>
              ) : (
                <ScrollArea className="h-[400px]">
                  <div className="space-y-4">
                    {pendingCharities.map((charity) => (
                      <CharityCard
                        key={charity.id}
                        charity={charity}
                        onDeny={(reason) => denyMutation.mutate({ charityId: charity.id, reason })}
                        onEdit={() => setEditing(charity)}
                        isDenying={denyMutation.isPending}
                        getStatusBadge={getStatusBadge}
                      />
                    ))}
                  </div>
                </ScrollArea>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="approved">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-green-500" />
                Approved Charities
              </CardTitle>
              <CardDescription>
                Correct a charity's X handle or Solana wallet. Changing the X handle clears its X confirmation until the charity confirms the new handle.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!approvedList.length ? (
                <div className="text-center py-8 text-muted-foreground">No approved charities</div>
              ) : (
                <ScrollArea className="h-[400px]">
                  <div className="space-y-2">
                    {approvedList.map((charity) => (
                      <div key={charity.id} className="flex items-center justify-between gap-4 rounded-lg border p-3" data-testid={`approved-charity-${charity.id}`}>
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium">{charity.name}</span>
                            <Badge variant={charity.onboarded ? "default" : "secondary"}>{charity.onboarded ? "Onboarded" : "Not onboarded"}</Badge>
                          </div>
                          <div className="text-xs text-muted-foreground flex flex-wrap gap-3">
                            <span>{charity.id}</span>
                            {charity.twitterHandle && <span>@{charity.twitterHandle} ({charity.xHandleVerified ? "confirmed" : "not confirmed"})</span>}
                            {charity.walletAddress && <code className="break-all">{charity.walletAddress}</code>}
                          </div>
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <Button size="sm" variant="outline" onClick={() => setEditing(charity)} data-testid={`button-edit-${charity.id}`}>
                            <Pencil className="h-3 w-3 mr-1" /> Edit
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => handleMergeApproved(charity)} data-testid={`button-merge-${charity.id}`}>
                            Merge into…
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              )}
              {!!mergedList.length && (
                <details className="mt-4 text-sm" data-testid="list-merged">
                  <summary className="cursor-pointer text-muted-foreground">Merged ({mergedList.length})</summary>
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                    {mergedList.map((m) => (
                      <li key={m.id}>
                        {m.name} <code>{m.id}</code> merged into <code>{m.mergedInto ?? "unknown"}</code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {!!excludedList.length && (
                <details className="mt-2 text-sm" data-testid="list-excluded">
                  <summary className="cursor-pointer text-muted-foreground">Excluded ({excludedList.length})</summary>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Political advocacy organizations are not listed. These records are hidden, not deleted; their tokens are unchanged.
                  </p>
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                    {excludedList.map((e) => (
                      <li key={e.id}>
                        {e.name} <code>{e.id}</code>
                        {e.tokens.length > 0 && <> ({e.tokens.length} token(s): {e.tokens.map((t) => t.mintAddress).join(", ")})</>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="launch-requests">
          <LaunchRequestsTab
            adminSecret={adminSecret}
            requests={launchRequestList}
            isLoading={launchRequestsLoading}
            onChanged={() => refetchLaunchRequests()}
          />
        </TabsContent>

        <TabsContent value="anomalies">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-yellow-500" />
                Fee Split Anomalies
              </CardTitle>
              <CardDescription>
                Tokens where the fee split BPS values don't sum to 10000 (1%). This may indicate a bug or legacy data.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!anomalyData?.anomalies?.length ? (
                <div className="text-center py-8 text-muted-foreground flex flex-col items-center gap-2">
                  <CheckCircle2 className="h-8 w-8 text-green-500" />
                  <p>No anomalies detected - all tokens have valid fee splits</p>
                </div>
              ) : (
                <ScrollArea className="h-[400px]">
                  <div className="space-y-4">
                    {anomalyData.anomalies.map((token) => (
                      <div 
                        key={token.id} 
                        className="rounded-lg border p-4 space-y-3"
                        data-testid={`anomaly-token-${token.id}`}
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Coins className="h-5 w-5 text-muted-foreground" />
                              <h3 className="font-semibold">{token.name}</h3>
                              <Badge variant="secondary">{token.symbol}</Badge>
                              {token.isTest && <Badge className="bg-purple-500/20 text-purple-600">TEST</Badge>}
                            </div>
                            
                            <div className="mt-2 grid grid-cols-4 gap-2 text-sm">
                              <div className="p-2 rounded bg-muted/50">
                                <div className="text-muted-foreground text-xs">Charity</div>
                                <div className="font-mono">{token.charityBps ?? "null"}</div>
                              </div>
                              <div className="p-2 rounded bg-muted/50">
                                <div className="text-muted-foreground text-xs">Buyback</div>
                                <div className="font-mono">{token.buybackBps ?? "null"}</div>
                              </div>
                              <div className="p-2 rounded bg-muted/50">
                                <div className="text-muted-foreground text-xs">Creator</div>
                                <div className="font-mono">{token.creatorBps ?? "null"}</div>
                              </div>
                              <div className="p-2 rounded bg-yellow-500/10 border border-yellow-500/30">
                                <div className="text-muted-foreground text-xs">Sum</div>
                                <div className="font-mono text-yellow-600">{token.bpsSum}</div>
                              </div>
                            </div>

                            <div className="mt-2 text-xs text-muted-foreground">
                              Launched: {new Date(token.launchedAt).toLocaleDateString()}
                            </div>
                            
                            {token.anomalyAcknowledgedAt && (
                              <div className="mt-2 flex items-center gap-1 text-xs text-green-600">
                                <CheckCircle2 className="h-3 w-3" />
                                Acknowledged {new Date(token.anomalyAcknowledgedAt).toLocaleDateString()}
                                {token.anomalyNotes && `: ${token.anomalyNotes}`}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {mergingApproved && (
        <MergeApprovedDialog
          charity={mergingApproved.charity}
          preview={mergingApproved.preview}
          adminSecret={adminSecret}
          onClose={() => setMergingApproved(null)}
          onMerged={() => {
            setMergingApproved(null);
            refetch();
            queryClient.invalidateQueries({ queryKey: ["/api/charities"] });
          }}
        />
      )}

      {editing && (
        <EditCharityDialog
          charity={editing}
          adminSecret={adminSecret}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refetch();
            queryClient.invalidateQueries({ queryKey: ["/api/charities"] });
          }}
        />
      )}

      <Dialog open={!!merging} onOpenChange={(open) => !open && setMerging(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Already in the directory</DialogTitle>
            <DialogDescription>
              {merging?.charity.name} matches an existing directory charity. Approving merges the application into that record:
              its verified email, EIN verification, X handle and confirmation, wallet and payout method are copied over, the
              directory id is kept so existing links and coins keep working, and the application is hidden.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {merging?.duplicates.map((d) => (
              <div key={d.id} className="rounded-lg border p-3 space-y-2" data-testid={`merge-target-${d.id}`}>
                <div className="font-medium">{d.name}</div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  <div>Record id: <code>{d.id}</code></div>
                  {d.website && <div>Website: {d.website}</div>}
                  {d.twitterHandle && <div>X: @{d.twitterHandle}</div>}
                  <div>Same {d.reasons.join(", ")}</div>
                  <div>Will copy: {d.willCopy.length ? d.willCopy.join(", ") : "nothing (the record already has it all)"}</div>
                </div>
                <Button
                  size="sm"
                  className="w-full"
                  disabled={approveMutation.isPending}
                  onClick={() => merging && approveMutation.mutate({ charityId: merging.charity.id, mergeIntoId: d.id })}
                  data-testid={`button-merge-into-${d.id}`}
                >
                  Merge into {d.name} and approve
                </Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              size="sm"
              disabled={approveMutation.isPending}
              onClick={() => merging && approveMutation.mutate({ charityId: merging.charity.id, keepSeparate: true })}
              data-testid="button-approve-separately"
            >
              Different organisation: approve separately
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MergeApprovedDialog({ charity, preview, adminSecret, onClose, onMerged }: {
  charity: PublicCharity;
  preview: DuplicatesResponse;
  adminSecret: string;
  onClose: () => void;
  onMerged: () => void;
}) {
  const { toast } = useToast();
  // Directory records come first, so the default target is the directory record
  const [targetId, setTargetId] = useState(preview.duplicates[0].id);
  const [saving, setSaving] = useState(false);
  const target = preview.duplicates.find((d) => d.id === targetId)!;

  const confirm = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/charities/${charity.id}/merge`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": adminSecret },
        body: JSON.stringify({ mergeIntoId: targetId }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Failed to merge charity");
      toast({ title: "Charity Merged", description: `${body.message}. ${body.tokensMoved} token(s) re-pointed.` });
      onMerged();
    } catch (err) {
      toast({ title: "Merge Failed", description: err instanceof Error ? err.message : "Something went wrong.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Merge {charity.name}</DialogTitle>
          <DialogDescription>
            <code>{charity.id}</code> will be hidden (status merged) and its links will open the record you choose.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="space-y-2">
            {preview.duplicates.map((d) => (
              <label key={d.id} className="flex items-start gap-2 rounded-lg border p-3 cursor-pointer" data-testid={`merge-option-${d.id}`}>
                <input type="radio" name="merge-target" checked={d.id === targetId} onChange={() => setTargetId(d.id)} className="mt-1" />
                <span>
                  <span className="font-medium">{d.name}</span> {d.directory && <Badge variant="secondary">Directory</Badge>}
                  <span className="block text-xs text-muted-foreground"><code>{d.id}</code>, same {d.reasons.join(", ")}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="rounded-lg bg-muted/50 p-3 space-y-1 text-xs" data-testid="merge-preview">
            <div><strong>Keeps:</strong> id <code>{target.id}</code>, name, listing,{" "}
              X handle {target.keeps.twitterHandle ? `@${target.keeps.twitterHandle} (${target.keeps.xHandleVerified ? "confirmed" : "not confirmed"})` : "none"},{" "}
              wallet {target.keeps.walletAddress ?? "none"}, payout {target.keeps.payoutMethod},{" "}
              {target.keeps.onboarded ? "onboarded" : "not onboarded"}</div>
            <div><strong>Copies:</strong> {target.willCopy.length ? target.willCopy.join(", ") : "nothing (the record already has it all)"}</div>
            <div><strong>Re-points:</strong> {preview.tokensToMove} launched token(s){preview.tokens.length ? `: ${preview.tokens.map((t) => t.mintAddress).join(", ")}` : ""}. Only the charity link changes; mints, fee splits and fee recipients don't.</div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={confirm} disabled={saving} data-testid="button-confirm-merge">
            {saving ? "Merging..." : `Merge into ${target.name}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface AdminLaunchRequest {
  id: string;
  status: "pending" | "approved" | "declined" | "expired" | "launched";
  charitySource: "local" | "change";
  charityId: string;
  charityName: string;
  charityEmail: string | null;
  charityEmailSent: boolean;
  coinName: string;
  coinSymbol: string;
  creatorWallet: string;
  createdAt: string;
}

// Permission requests before launch (server/launch-requests.ts). A pending request the charity was
// never emailed (no address on file, or the send failed) can be sent to a contact the admin found.
function LaunchRequestsTab({ adminSecret, requests, isLoading, onChanged }: {
  adminSecret: string;
  requests: AdminLaunchRequest[];
  isLoading: boolean;
  onChanged: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="h-5 w-5" />
          Launch Requests
        </CardTitle>
        <CardDescription>
          Creators' permission requests to charities that haven't onboarded. If a charity was never emailed, add a contact
          email and send the approval email; a new link replaces any earlier one.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="text-center py-8 text-muted-foreground">Loading...</div>
        ) : !requests.length ? (
          <div className="text-center py-8 text-muted-foreground">No launch requests</div>
        ) : (
          <ScrollArea className="h-[480px]">
            <div className="space-y-3 pr-4">
              {requests.map((r) => (
                <LaunchRequestRow key={r.id} request={r} adminSecret={adminSecret} onSent={onChanged} />
              ))}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}

function LaunchRequestRow({ request, adminSecret, onSent }: { request: AdminLaunchRequest; adminSecret: string; onSent: () => void }) {
  const { toast } = useToast();
  const [email, setEmail] = useState(request.charityEmail ?? "");
  const [saveToCharity, setSaveToCharity] = useState(request.charitySource === "local");
  const [sending, setSending] = useState(false);
  const stuck = request.status === "pending" && !request.charityEmailSent;
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const send = async () => {
    setSending(true);
    try {
      const res = await fetch(`/api/admin/launch-requests/${request.id}/send-email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": adminSecret },
        body: JSON.stringify({ email: email.trim(), saveToCharity: request.charitySource === "local" && saveToCharity }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.success) throw new Error(body.error || "The email couldn't be sent");
      toast({
        title: "Approval email sent",
        description: [
          `Sent to ${email.trim()}.`,
          body.charityEmailSaved ? "Saved on the charity record." : body.charityEmailNote,
        ].filter(Boolean).join(" "),
      });
      onSent();
    } catch (err) {
      toast({ title: "Email not sent", description: err instanceof Error ? err.message : "Something went wrong.", variant: "destructive" });
      onSent();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-lg border p-3 space-y-2 text-sm" data-testid={`launch-request-row-${request.id}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-medium">{request.coinName} (${request.coinSymbol})</span>
        <span className="text-muted-foreground">for {request.charityName}</span>
        <Badge variant={request.status === "pending" ? "secondary" : "outline"}>{request.status}</Badge>
        <Badge variant={request.charityEmailSent ? "default" : "destructive"} data-testid={`badge-email-${request.id}`}>
          {request.charityEmailSent ? "Email sent" : "Email not sent"}
        </Badge>
      </div>
      <div className="text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
        <span>Creator <code className="break-all">{request.creatorWallet}</code></span>
        <span>{new Date(request.createdAt).toLocaleDateString()}</span>
        <span>{request.charitySource === "local" ? "Directory" : "Change API"} <code>{request.charityId}</code></span>
        {request.charityEmail && <span>To {request.charityEmail}</span>}
      </div>
      {stuck && (
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex gap-2">
            <Input
              type="email"
              placeholder="Charity contact email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              data-testid={`input-request-email-${request.id}`}
            />
            <Button size="sm" onClick={send} disabled={sending || !emailValid} data-testid={`button-send-request-email-${request.id}`}>
              {sending ? "Sending..." : "Send approval email"}
            </Button>
          </div>
          {request.charitySource === "local" && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox checked={saveToCharity} onCheckedChange={(v) => setSaveToCharity(v === true)} data-testid={`checkbox-save-email-${request.id}`} />
              Also save this email on the charity record, so future requests reach it
            </label>
          )}
        </div>
      )}
    </div>
  );
}

function EditCharityDialog({ charity, adminSecret, onClose, onSaved }: {
  charity: EditableCharity;
  adminSecret: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [handle, setHandle] = useState(charity.twitterHandle ?? "");
  const [wallet, setWallet] = useState(charity.walletAddress ?? "");
  const [saving, setSaving] = useState(false);

  const handleChanged = handle.trim() !== (charity.twitterHandle ?? "");
  const walletChanged = wallet.trim() !== (charity.walletAddress ?? "");
  const handleCheck = handleChanged ? normalizeXHandle(handle) : null;
  const handleError = handleCheck && !handleCheck.ok ? handleCheck.error : null;
  const walletError = walletChanged && !isValidSolanaPublicKey(wallet.trim()) ? "That isn't a valid Solana wallet address" : null;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/charities/${charity.id}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-secret": adminSecret },
        body: JSON.stringify({
          ...(handleChanged ? { twitterHandle: handle } : {}),
          ...(walletChanged ? { walletAddress: wallet.trim() } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Failed to update charity");
      toast({
        title: "Charity Updated",
        description: body.twitterHandle && !body.xHandleVerified
          ? `X handle @${body.twitterHandle} is not confirmed yet. Send the charity its confirm link.`
          : "Changes saved.",
      });
      onSaved();
    } catch (err) {
      toast({ title: "Update Failed", description: err instanceof Error ? err.message : "Something went wrong.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit {charity.name}</DialogTitle>
          <DialogDescription>
            Changing the X handle clears its X confirmation: the charity confirms the new handle by signing in with it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="edit-x-handle">X handle</Label>
            <Input id="edit-x-handle" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="julianasfarm" data-testid="input-edit-x-handle" />
            {handleError ? (
              <p className="text-sm text-destructive">{handleError}</p>
            ) : handleCheck?.ok ? (
              <p className="text-xs text-muted-foreground">Will be saved as @{handleCheck.handle}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="edit-wallet">Solana wallet</Label>
            <Input id="edit-wallet" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder="Solana public key" data-testid="input-edit-wallet" />
            {walletError && <p className="text-sm text-destructive">{walletError}</p>}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={save}
            disabled={saving || (!handleChanged && !walletChanged) || !!handleError || !!walletError || (handleChanged && !handle.trim())}
            data-testid="button-save-charity"
          >
            {saving ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface CharityCardProps {
  charity: Charity;
  onApprove?: () => void;
  onDeny?: (reason?: string) => void;
  onEdit?: () => void;
  isApproving?: boolean;
  isDenying?: boolean;
  getStatusBadge: (charity: Charity) => JSX.Element;
}

function CharityCard({ charity, onApprove, onDeny, onEdit, isApproving, isDenying, getStatusBadge }: CharityCardProps) {
  return (
    <div className="rounded-lg border p-4" data-testid={`charity-card-${charity.id}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <Building2 className="h-5 w-5 text-muted-foreground" />
            <h3 className="font-semibold">{charity.name}</h3>
            {getStatusBadge(charity)}
          </div>
          
          {charity.description && (
            <p className="text-sm text-muted-foreground">{charity.description}</p>
          )}
          
          <div className="flex flex-wrap gap-4 text-sm">
            {charity.website && (
              <a 
                href={charity.website} 
                target="_blank" 
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-primary hover:underline"
              >
                <Globe className="h-3 w-3" />
                Website
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {charity.email && (
              <span className="flex items-center gap-1 text-muted-foreground">
                <Mail className="h-3 w-3" />
                {charity.email}
              </span>
            )}
          </div>

          <div className="flex items-center gap-4 text-xs text-muted-foreground flex-wrap">
            <span className="flex items-center gap-1">
              <Mail className={`h-3 w-3 ${charity.emailVerifiedAt ? 'text-green-500' : 'text-muted-foreground'}`} />
              Email: {charity.emailVerifiedAt ? 'Verified' : 'Pending'}
            </span>
            {(charity.payoutMethod === "wallet" || !charity.payoutMethod) && (
              <span className="flex items-center gap-1">
                <Wallet className={`h-3 w-3 ${charity.walletVerifiedAt ? 'text-green-500' : 'text-muted-foreground'}`} />
                Wallet: {charity.walletVerifiedAt ? 'Verified' : 'Pending'}
              </span>
            )}
            {charity.payoutMethod === "twitter" && (
              <Badge variant="outline" className="border-blue-500/50 text-blue-500 text-xs">
                <Twitter className="h-3 w-3 mr-1" />
                X Account Payout
              </Badge>
            )}
            {charity.payoutMethod === "twitter" && (
              <span className="flex items-center gap-1" data-testid={`text-x-confirmed-${charity.id}`}>
                <Twitter className={`h-3 w-3 ${charity.xHandleVerified ? 'text-green-500' : 'text-muted-foreground'}`} />
                X: {charity.xHandleVerified ? 'Confirmed' : 'Not confirmed'}
              </span>
            )}
          </div>

          {charity.walletAddress && charity.payoutMethod !== "twitter" && (
            <code className="text-xs bg-muted px-2 py-1 rounded block w-fit">
              {charity.walletAddress}
            </code>
          )}
          
          {charity.twitterHandle && (
            <a 
              href={`https://x.com/${charity.twitterHandle.replace(/^@/, '')}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 text-sm text-blue-500 hover:underline w-fit"
              data-testid={`link-twitter-${charity.id}`}
            >
              <Twitter className="h-4 w-4" />
              @{charity.twitterHandle.replace(/^@/, '')}
              <ExternalLink className="h-3 w-3" />
              <span className="text-xs text-muted-foreground">(verify this account is legitimate)</span>
            </a>
          )}
          {charity.payoutMethod === "twitter" && !charity.xHandleVerified && (
            <p className="text-xs text-muted-foreground">
              Confirm link for the charity: <code className="break-all">{`${window.location.origin}/charities/${charity.id}/confirm-x`}</code>
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          {onApprove && (
            <Button 
              size="sm" 
              onClick={onApprove}
              disabled={isApproving}
              data-testid={`button-approve-${charity.id}`}
            >
              {isApproving ? "Approving..." : "Approve"}
            </Button>
          )}
          {onEdit && (
            <Button size="sm" variant="outline" onClick={onEdit} data-testid={`button-edit-${charity.id}`}>
              <Pencil className="h-3 w-3 mr-1" /> Edit
            </Button>
          )}
          {onDeny && (
            <Button 
              size="sm" 
              variant="outline"
              onClick={() => onDeny()}
              disabled={isDenying}
              data-testid={`button-deny-${charity.id}`}
            >
              {isDenying ? "Denying..." : "Deny"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
