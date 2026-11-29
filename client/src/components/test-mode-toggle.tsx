import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { FlaskConical } from "lucide-react";

// Test launch toggle: a dry run on GoodBags' server (POST /api/tokens/test-launch). Shown first in the launch form.
export function TestModeToggle({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (checked: boolean) => void }) {
  return (
    <div className="rounded-lg border border-purple-500/30 bg-purple-500/5 p-4" data-testid="section-test-mode">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="switch-test-mode" className="flex items-center gap-2 cursor-pointer">
          <FlaskConical className="h-4 w-4 text-purple-500 shrink-0" />
          <span className="text-sm font-medium">Test launch (no wallet, no transaction, nothing on-chain)</span>
        </Label>
        <Switch
          id="switch-test-mode"
          checked={checked}
          onCheckedChange={onCheckedChange}
          data-testid="switch-test-mode"
        />
      </div>
      {checked && (
        <p className="mt-3 pt-3 border-t border-purple-500/20 text-xs text-purple-600 dark:text-purple-400">
          Runs the launch flow as a dry run: GoodBags checks your details, charity and donation choice and shows
          the fee split your coin would get. You don't need to log in or connect a wallet, nothing is signed,
          no SOL is spent, and nothing is saved or shown anywhere on the site.
        </p>
      )}
    </div>
  );
}

// Stays in view (sticky) while the creator scrolls the form
export function TestModeBanner({ active }: { active: boolean }) {
  if (!active) return null;
  return (
    <div
      className="sticky top-2 z-20 flex items-center gap-2 rounded-md border border-purple-500/40 bg-purple-100 px-3 py-2 text-sm font-medium text-purple-800 shadow-sm dark:bg-purple-950 dark:text-purple-200"
      role="status"
      data-testid="banner-test-mode"
    >
      <FlaskConical className="h-4 w-4 shrink-0" />
      Test Mode: nothing will be launched and no SOL will be spent.
    </div>
  );
}
