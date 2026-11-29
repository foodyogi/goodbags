import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, X } from "lucide-react";

interface AdminSearchBarProps {
  value: string;
  onChange: (value: string) => void;
  shown: number;
  total: number;
}

// The admin charity page's search box, with "12 of 296" and a clear button
export function AdminSearchBar({ value, onChange, shown, total }: AdminSearchBarProps) {
  return (
    <div className="flex items-center gap-3 mb-4" data-testid="admin-search">
      <div className="relative flex-1">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          type="search"
          placeholder="Search name, id, X handle, website, email, EIN, coin or wallet"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="pl-10"
          aria-label="Search charities and launch requests"
          data-testid="input-admin-search"
        />
      </div>
      <span className="text-sm text-muted-foreground whitespace-nowrap" data-testid="text-admin-search-count">
        {shown} of {total}
      </span>
      {value && (
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")} className="gap-1" data-testid="button-clear-admin-search">
          <X className="h-3 w-3" /> Clear
        </Button>
      )}
    </div>
  );
}
