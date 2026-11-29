import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Mail, Rocket } from "lucide-react";
import { CoinPreview } from "@/components/coin-preview";
import {
  LAUNCH_REQUEST_STATUS_LABEL,
  launchFromRequestPath,
  loadLaunchRequests,
  type LaunchRequestView,
} from "@/lib/launch-requests";

// The creator's permission requests (kept in this browser), with "Approved, ready to launch"
export function LaunchRequestsList({ walletAddress }: { walletAddress?: string }) {
  const stored = loadLaunchRequests();
  const { data } = useQuery<{ requests: LaunchRequestView[] }>({
    queryKey: ["/api/launch-requests/mine", stored.map((r) => r.id).join(",")],
    queryFn: async () => {
      const res = await fetch("/api/launch-requests/mine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: stored.map(({ id, key }) => ({ id, key })) }),
      });
      return res.ok ? res.json() : { requests: [] };
    },
    enabled: stored.length > 0,
  });

  const requests = (data?.requests ?? []).filter((r) => !walletAddress || r.creatorWallet === walletAddress);
  if (!requests.length) return null;

  return (
    <div data-testid="section-launch-requests">
      <h2 className="text-xl font-bold mb-4 flex items-center gap-2">
        <Mail className="h-5 w-5 text-primary" />
        Permission Requests ({requests.length})
      </h2>
      <div className="space-y-3">
        {requests.map((request) => {
          const key = stored.find((s) => s.id === request.id)?.key;
          return (
            <Card key={request.id} data-testid={`launch-request-${request.id}`}>
              <CardContent className="py-4 flex items-center justify-between gap-4 flex-wrap">
                <div className="space-y-1">
                  {request.coin.imageUrl && (
                    <CoinPreview imageUrl={request.coin.imageUrl} name={request.coin.name} symbol={request.coin.symbol} size="sm" />
                  )}
                  <p className="font-medium">{request.coin.name} ({request.coin.symbol}) for {request.charityName}</p>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant={request.status === "approved" ? "default" : "secondary"} data-testid={`status-launch-request-${request.id}`}>
                      {LAUNCH_REQUEST_STATUS_LABEL[request.status]}
                    </Badge>
                    {request.status === "pending" && !request.charityEmailSent && (
                      <span className="text-xs text-muted-foreground">The charity hasn't been emailed (no address on file).</span>
                    )}
                  </div>
                  {request.decisionNote && <p className="text-xs text-muted-foreground">Note from the charity: {request.decisionNote}</p>}
                </div>
                {request.status === "approved" && key && (
                  <Link href={launchFromRequestPath({ id: request.id, key })}>
                    <Button size="sm" className="gap-2" data-testid={`button-launch-request-${request.id}`}>
                      <Rocket className="h-4 w-4" /> Launch now
                    </Button>
                  </Link>
                )}
                {request.status === "launched" && request.launchedMint && (
                  <Link href={`/tokens/${request.launchedMint}`}>
                    <Button size="sm" variant="outline">View coin</Button>
                  </Link>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
