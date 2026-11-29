import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Coins, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface CoinPreviewProps {
  imageUrl: string | null | undefined;
  name?: string | null;
  symbol?: string | null;
  // Shown on the launch form only: clears the image
  onRemove?: () => void;
  size?: "md" | "sm";
}

/**
 * How the coin will look: its image in a round coin frame, with the name and ticker beside it.
 * Used on the launch form, the charity's approval page and the creator's launch request card.
 * A link that doesn't load shows a placeholder and a short message instead of a broken image.
 */
export function CoinPreview(props: CoinPreviewProps) {
  const [failed, setFailed] = useState(false);
  // A new link gets a fresh try
  useEffect(() => setFailed(false), [props.imageUrl]);
  return <CoinPreviewView {...props} failed={failed} onError={() => setFailed(true)} />;
}

export function CoinPreviewView({
  imageUrl,
  name,
  symbol,
  onRemove,
  size = "md",
  failed,
  onError,
}: CoinPreviewProps & { failed: boolean; onError?: () => void }) {
  const url = imageUrl?.trim();
  if (!url) return null;
  const frame = cn(
    "shrink-0 rounded-full border-4 border-amber-400/70 shadow-[0_0_0_2px_rgba(0,0,0,0.08)] overflow-hidden bg-muted flex items-center justify-center",
    size === "md" ? "h-24 w-24" : "h-12 w-12 border-2"
  );
  return (
    <div className="flex items-center gap-4 rounded-lg border bg-muted/30 p-3" data-testid="coin-preview">
      <div className={frame}>
        {failed ? (
          <Coins className={cn("text-muted-foreground", size === "md" ? "h-10 w-10" : "h-5 w-5")} data-testid="coin-preview-placeholder" />
        ) : (
          <img src={url} alt={name ? `${name} coin` : "Coin image"} className="h-full w-full object-cover" onError={onError} data-testid="coin-preview-image" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-semibold truncate" data-testid="coin-preview-name">{name?.trim() || "Your coin"}</p>
        <p className="text-sm text-muted-foreground" data-testid="coin-preview-symbol">{symbol?.trim() ? `$${symbol.trim().toUpperCase()}` : "$TICKER"}</p>
        {failed && (
          <p className="text-xs text-destructive mt-1" data-testid="coin-preview-error">This image link didn't load, check the URL</p>
        )}
      </div>
      {onRemove && (
        <Button type="button" variant="ghost" size="sm" onClick={onRemove} className="gap-1" data-testid="button-remove-image">
          <X className="h-3 w-3" /> Remove
        </Button>
      )}
    </div>
  );
}
