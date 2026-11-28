import { useState, useMemo, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Loader2, Search, CheckCircle2, ExternalLink, Building2, Heart, Twitter, MapPin, Wallet, Mail, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PublicCharity as Charity } from "@shared/public";
import { NEW_LAUNCH_MIN_CHARITY_PERCENT } from "@shared/feeSplit";
import { isCharityOnboarded } from "@shared/charities";
import { isExcludedOrganization } from "@shared/excluded-organizations";
import { Link } from "wouter";

interface CharityOption {
  id: string;
  name: string;
  mission?: string | null;
  category: string;
  website?: string | null;
  logoUrl?: string | null;
  solanaAddress?: string | null;
  twitterHandle?: string | null;
  xHandleVerified?: boolean | null; // True if X handle confirmed working with Bags.fm
  countryName?: string | null;
  source: "local" | "change";
  email?: string | null;
  // Not onboarded: a creator can choose it, and asks the charity's permission before launching
  onboarded?: boolean;
  ein?: string | null;
}

interface ChangeApiResult {
  id: string;
  name: string;
  ein?: string | null;
  mission?: string | null;
  category: string;
  website?: string | null;
  email?: string | null;
  logoUrl?: string | null;
  solanaAddress?: string | null;
  twitterHandle?: string | null;
  hasSolanaWallet: boolean;
}

interface CharitySearchProps {
  onSelect: (charity: CharityOption) => void;
  selectedId?: string | null;
}

const categoryNames: Record<string, string> = {
  hunger: "End Hunger",
  environment: "Environment",
  education: "Education",
  health: "Health & Medicine",
  animals: "Animal Welfare",
  disaster: "Disaster Relief",
  community: "Community Development",
  other: "Other Causes",
};

export function CharitySearch({ onSelect, selectedId }: CharitySearchProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [showOnlyWithX, setShowOnlyWithX] = useState(false);
  const [showOnlyWithWallet, setShowOnlyWithWallet] = useState(false);

  const { data: localCharities, isLoading: localLoading } = useQuery<Charity[]>({
    queryKey: ["/api/charities"],
  });

  // The search route returns { nonprofits }, already without excluded organizations
  const { data: changeResults, isLoading: changeLoading, isFetching: changeFetching, error: changeError } = useQuery<{ nonprofits: ChangeApiResult[] }>({
    queryKey: ["/api/charities/change/search", debouncedQuery],
    queryFn: async () => {
      if (!debouncedQuery || debouncedQuery.length < 2) {
        return { nonprofits: [] };
      }
      const res = await fetch(`/api/charities/change/search?q=${encodeURIComponent(debouncedQuery)}`);
      if (!res.ok) {
        const error = await res.json().catch(() => ({ error: "Search failed" }));
        throw new Error(error.error || "Search failed");
      }
      return res.json();
    },
    enabled: debouncedQuery.length >= 2,
    staleTime: 60000,
  });

  useEffect(() => {
    const timeout = setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 300);
    return () => clearTimeout(timeout);
  }, [searchQuery]);

  const allCharities = useMemo(() => {
    const results: CharityOption[] = [];
    const seenIds = new Set<string>();

    if (localCharities) {
      for (const c of localCharities) {
        if (c.status !== "verified") continue;
        
        const matchesSearch = !searchQuery.trim() || 
          c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          c.description?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          c.twitterHandle?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          c.countryName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
          categoryNames[c.category]?.toLowerCase().includes(searchQuery.toLowerCase());
        
        if (!matchesSearch) continue;
        
        seenIds.add(`local-${c.id}`);
        results.push({
          id: `local-${c.id}`,
          name: c.name,
          mission: c.description,
          category: c.category,
          website: c.website,
          logoUrl: null,
          solanaAddress: c.walletAddress,
          twitterHandle: c.twitterHandle,
          xHandleVerified: c.xHandleVerified,
          countryName: c.countryName,
          source: "local",
          email: null,
          onboarded: isCharityOnboarded(c),
        });
      }
    }

    if (changeResults?.nonprofits) {
      for (const c of changeResults.nonprofits) {
        const changeId = `change-${c.id}`;
        if (seenIds.has(changeId)) continue;
        
        seenIds.add(changeId);
        results.push({
          id: changeId,
          name: c.name,
          mission: c.mission,
          category: c.category,
          website: c.website,
          logoUrl: c.logoUrl,
          solanaAddress: c.solanaAddress,
          twitterHandle: c.twitterHandle,
          countryName: "United States",
          source: "change",
          email: c.email,
          ein: c.ein,
          onboarded: isCharityOnboarded(c),
        });
      }
    }

    // Political advocacy organizations are never listed (the server filters them too)
    return results.filter((c) => !isExcludedOrganization({ name: c.name, ein: c.ein, twitterHandle: c.twitterHandle }));
  }, [localCharities, changeResults, searchQuery]);

  const filteredCharities = useMemo(() => {
    return allCharities.filter(c => {
      // Only show charities with VERIFIED X handles when filter is on
      if (showOnlyWithX && !(c.twitterHandle && c.xHandleVerified)) return false;
      if (showOnlyWithWallet && !c.solanaAddress) return false;
      return true;
    });
  }, [allCharities, showOnlyWithX, showOnlyWithWallet]);

  // Onboarded charities first; the rest are marked "Not onboarded yet" and need the charity's permission
  const selectable = useMemo(
    () => [...filteredCharities].sort((a, b) => Number(!!b.onboarded) - Number(!!a.onboarded)),
    [filteredCharities]
  );

  const handleSelect = (charity: CharityOption) => {
    onSelect(charity);
  };

  const isLoading = localLoading;
  const isSearching = changeFetching && debouncedQuery.length >= 2;

  const changeCount = changeResults?.nonprofits?.length || 0;

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          type="text"
          placeholder="Search charities and nonprofits..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-10"
          data-testid="input-charity-search"
        />
        {isSearching && (
          <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 animate-spin text-muted-foreground" />
        )}
      </div>

      <div className="flex flex-wrap items-center gap-4 p-2 rounded-md bg-muted/50">
        <div className="flex items-center gap-2">
          <Switch
            id="filter-x"
            checked={showOnlyWithX}
            onCheckedChange={setShowOnlyWithX}
            data-testid="toggle-filter-x"
          />
          <Label htmlFor="filter-x" className="text-sm flex items-center gap-1 cursor-pointer">
            <Twitter className="h-3 w-3 text-blue-500" />
            Verified X Handle
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            id="filter-wallet"
            checked={showOnlyWithWallet}
            onCheckedChange={setShowOnlyWithWallet}
            data-testid="toggle-filter-wallet"
          />
          <Label htmlFor="filter-wallet" className="text-sm flex items-center gap-1 cursor-pointer">
            <Wallet className="h-3 w-3 text-green-500" />
            Has SOL Wallet
          </Label>
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-sm text-muted-foreground">Loading charities...</span>
        </div>
      )}

      {changeError && debouncedQuery.length >= 2 && (
        <div className="rounded-md bg-amber-500/10 border border-amber-500/20 p-3 text-sm text-amber-700 dark:text-amber-400">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            <span>Could not search external charities. Showing local results only.</span>
          </div>
        </div>
      )}

      {!isLoading && selectable.length === 0 && searchQuery && (
        <div className="text-center py-8 text-muted-foreground">
          <Heart className="h-8 w-8 mx-auto mb-2 opacity-50" />
          <p className="text-sm">No charities found</p>
          <p className="text-xs mt-1">Try a different search term or adjust filters</p>
        </div>
      )}

      {!isLoading && selectable.length > 0 && (
        <ScrollArea className={selectable.length > 3 ? "h-[320px]" : undefined}>
          <div className="space-y-2 pr-4">
            {selectable.map((charity) => (
              <CharityCard
                key={charity.id}
                charity={charity}
                isSelected={selectedId === charity.id}
                onSelect={() => handleSelect(charity)}
                disabled={false}
              />
            ))}
            
          </div>
        </ScrollArea>
      )}

      {!isLoading && (
        <p className="text-xs text-center text-muted-foreground" data-testid="text-charity-directory-link">
          Don't see your charity?{" "}
          <Link href="/charities" className="text-primary hover:underline">See the directory</Link>
          {" "}or{" "}
          <Link href="/charities/apply" className="text-primary hover:underline">invite it to register</Link>.
          {debouncedQuery.length >= 2 && changeCount > 0 && ` Includes ${changeCount} from Change API search.`}
        </p>
      )}
    </div>
  );
}

interface CharityCardProps {
  charity: CharityOption;
  isSelected: boolean;
  onSelect: () => void;
  disabled: boolean;
}

function CharityCard({ charity, isSelected, onSelect, disabled }: CharityCardProps) {
  const hasX = !!charity.twitterHandle;
  const isXVerified = hasX && charity.xHandleVerified === true;
  const hasWallet = !!charity.solanaAddress;
  
  return (
    <div
      onClick={disabled ? undefined : onSelect}
      className={cn(
        "w-full text-left rounded-lg border p-3 transition-colors",
        disabled 
          ? "opacity-60 cursor-not-allowed bg-muted/30" 
          : "hover-elevate cursor-pointer",
        isSelected && !disabled
          ? "border-primary bg-primary/5"
          : "border-border"
      )}
      data-testid={`charity-option-${charity.id}`}
    >
      <div className="flex items-start gap-3">
        <div className={cn(
          "h-10 w-10 rounded-md flex items-center justify-center flex-shrink-0",
          disabled ? "bg-muted" : "bg-pink-500/10"
        )}>
          {charity.logoUrl ? (
            <img src={charity.logoUrl} alt={charity.name} className="h-8 w-8 rounded object-cover" />
          ) : (
            <Heart className={cn("h-5 w-5", disabled ? "text-muted-foreground" : "text-pink-500")} />
          )}
        </div>
        
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium truncate">{charity.name}</span>
            {charity.source === "local" && charity.onboarded !== false && (
              <Badge variant="default" className="text-xs bg-green-600">
                <CheckCircle2 className="h-3 w-3 mr-1" />
                Verified
              </Badge>
            )}
            {charity.source === "change" && (
              <Badge variant="secondary" className="text-xs">
                <Building2 className="h-3 w-3 mr-1" />
                Change API
              </Badge>
            )}
            {charity.onboarded === false && (
              <Badge variant="outline" className="text-xs border-amber-500/40 text-amber-600 dark:text-amber-400" data-testid={`badge-not-onboarded-${charity.id}`}>
                Not onboarded yet
              </Badge>
            )}
          </div>
          {charity.onboarded === false && (
            <p className="text-xs text-muted-foreground mt-1">You'll ask this charity for permission before the coin is launched.</p>
          )}
          
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge variant="outline" className="text-xs">
              {categoryNames[charity.category] || charity.category}
            </Badge>
            {charity.countryName && (
              <Badge variant="secondary" className="text-xs">
                <MapPin className="h-3 w-3 mr-1" />
                {charity.countryName}
              </Badge>
            )}
          </div>
          
          <div className="flex items-center gap-3 mt-2 flex-wrap">
            {isXVerified ? (
              <div className="flex items-center gap-1 text-xs text-blue-500">
                <Twitter className="h-3 w-3" />
                @{charity.twitterHandle}
                <Badge variant="outline" className="text-xs bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/20">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Verified
                </Badge>
              </div>
            ) : hasX ? (
              <div className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                <Twitter className="h-3 w-3" />
                @{charity.twitterHandle}
                <Badge variant="outline" className="text-xs bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20">
                  Unverified
                </Badge>
              </div>
            ) : (
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <Twitter className="h-3 w-3" />
                No X handle
              </div>
            )}
            
            {hasWallet ? (
              <div className="flex items-center gap-1 text-xs text-green-600">
                <Wallet className="h-3 w-3" />
                SOL Wallet
              </div>
            ) : (
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <Wallet className="h-3 w-3" />
                No wallet
              </div>
            )}
          </div>
          
          {disabled && (
            <div className="mt-2 p-2 rounded bg-muted/50 text-xs">
              <p className="font-medium text-foreground mb-1">Help this charity accept crypto!</p>
              {charity.email ? (
                <a 
                  href={`mailto:${charity.email}?subject=${encodeURIComponent("Raise funds through charity coins on GoodBags")}&body=${encodeURIComponent(
                    `Hi,\n\nI wanted to let you know about GoodBags (goodbags.tech). People launch Solana coins on Bags.fm with a charity's share written into the fee split: at least ${NEW_LAUNCH_MIN_CHARITY_PERCENT}% of each coin's shared trading fees go to the charity, which claims them on-chain.\n\nTo receive your share, you just need a verified X account or a Solana wallet.\n\nLearn more at goodbags.tech`
                  )}`}
                  className="text-primary hover:underline inline-flex items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Mail className="h-3 w-3" />
                  Contact: {charity.email}
                </a>
              ) : charity.website ? (
                <a 
                  href={charity.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline inline-flex items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <ExternalLink className="h-3 w-3" />
                  Visit website to contact
                </a>
              ) : (
                <span className="text-muted-foreground">Search for their contact info online</span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface SelectedCharityDisplayProps {
  charity: CharityOption;
  onClear: () => void;
}

export function SelectedCharityDisplay({ charity, onClear }: SelectedCharityDisplayProps) {
  const hasX = !!charity.twitterHandle;
  const isXVerified = hasX && charity.xHandleVerified === true;
  const hasWallet = !!charity.solanaAddress;
  
  return (
    <div className="rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-start gap-3">
        <div className="h-12 w-12 rounded-md bg-pink-500/10 flex items-center justify-center">
          {charity.logoUrl ? (
            <img src={charity.logoUrl} alt={charity.name} className="h-10 w-10 rounded object-cover" />
          ) : (
            <Heart className="h-6 w-6 text-pink-500" />
          )}
        </div>
        
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-medium">{charity.name}</span>
              {charity.source === "local" && charity.onboarded !== false && (
                <Badge variant="default">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Verified
                </Badge>
              )}
              {charity.source === "change" && (
                <Badge variant="secondary">
                  <Building2 className="h-3 w-3 mr-1" />
                  Change API
                </Badge>
              )}
              {charity.onboarded === false && (
                <Badge variant="outline" className="border-amber-500/40 text-amber-600 dark:text-amber-400" data-testid="badge-selected-not-onboarded">
                  Not onboarded yet
                </Badge>
              )}
            </div>
          </div>
          
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <Badge variant="outline" className="text-xs">
              {categoryNames[charity.category] || charity.category}
            </Badge>
            {charity.countryName && (
              <Badge variant="secondary" className="text-xs">
                <MapPin className="h-3 w-3 mr-1" />
                {charity.countryName}
              </Badge>
            )}
          </div>
          
          <div className="flex items-center gap-3 mt-2 flex-wrap">
            {isXVerified && (
              <div className="flex items-center gap-1 text-sm text-blue-500">
                <Twitter className="h-4 w-4" />
                <a 
                  href={`https://x.com/${charity.twitterHandle}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:underline"
                >
                  @{charity.twitterHandle}
                </a>
                <Badge variant="outline" className="text-xs bg-green-500/10 text-green-600 dark:text-green-400 border-green-500/20 ml-1">
                  <CheckCircle2 className="h-3 w-3 mr-1" />
                  Verified
                </Badge>
              </div>
            )}
            
            {hasWallet && (
              <div className="flex items-center gap-1 text-sm text-green-600">
                <Wallet className="h-4 w-4" />
                <span>Direct SOL</span>
              </div>
            )}
          </div>
          
          <div className="flex items-center gap-3 mt-2">
            {charity.website && (
              <a 
                href={charity.website} 
                target="_blank" 
                rel="noopener noreferrer"
                className="text-xs text-primary hover:underline inline-flex items-center gap-1"
              >
                <ExternalLink className="h-3 w-3" />
                Website
              </a>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClear}
              className="text-xs h-auto py-1"
              data-testid="button-change-charity"
            >
              Change
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
