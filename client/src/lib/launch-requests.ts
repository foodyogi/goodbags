// The creator's launch requests, kept in this browser. Each entry holds the request id and the key
// that only the creator has (the server stores just its hash), so it can show and launch the request.
const STORAGE_KEY = "goodbags_launch_requests";

export interface StoredLaunchRequest {
  id: string;
  key: string;
  charityName: string;
  symbol: string;
}

export function loadLaunchRequests(): StoredLaunchRequest[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((r) => typeof r?.id === "string" && typeof r?.key === "string") : [];
  } catch {
    return [];
  }
}

export function saveLaunchRequest(request: StoredLaunchRequest): void {
  try {
    const others = loadLaunchRequests().filter((r) => r.id !== request.id);
    localStorage.setItem(STORAGE_KEY, JSON.stringify([request, ...others].slice(0, 50)));
  } catch {
    // Storage unavailable (private window): the creator still has the emailed link
  }
}

export function launchFromRequestPath(request: Pick<StoredLaunchRequest, "id" | "key">): string {
  return `/launch?request=${encodeURIComponent(request.id)}&key=${encodeURIComponent(request.key)}`;
}

export interface LaunchRequestView {
  id: string;
  status: "pending" | "approved" | "declined" | "expired" | "launched";
  charitySource: "local" | "change";
  charityId: string;
  charityRecordId: string | null;
  charityName: string;
  creatorWallet: string;
  coin: { name: string; symbol: string; description: string | null; imageUrl: string | null; initialBuyAmount: string; donateCreatorPercent: number };
  confirmedRecipientType: "wallet" | "twitter" | null;
  confirmedRecipient: string | null;
  decisionNote: string | null;
  charityEmailSent: boolean;
  launchedMint: string | null;
  expiresAt: string;
  createdAt: string;
}

export const LAUNCH_REQUEST_STATUS_LABEL: Record<LaunchRequestView["status"], string> = {
  pending: "Waiting for the charity",
  approved: "Approved, ready to launch",
  declined: "Declined by the charity",
  expired: "Expired",
  launched: "Launched",
};
