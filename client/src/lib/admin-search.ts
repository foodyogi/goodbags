// Admin charity page search: case-insensitive, and EINs or other values match with or without dashes
type Field = string | null | undefined;

const lower = (value: string) => value.toLowerCase().trim();
const compact = (value: string) => lower(value).replace(/[\s-]/g, "");

export function matchesSearch(fields: Field[], query: string): boolean {
  const q = lower(query);
  if (!q) return true;
  const qCompact = compact(query);
  return fields.some((field) => {
    if (!field) return false;
    return lower(field).includes(q) || (!!qCompact && compact(field).includes(qCompact));
  });
}

export interface SearchableCharity {
  id: string;
  name: string;
  twitterHandle?: string | null;
  website?: string | null;
  email?: string | null;
  registrationNumber?: string | null;
}

// Name, id, X handle (with or without @), website, email and EIN
export function charitySearchFields(c: SearchableCharity): Field[] {
  return [c.name, c.id, c.twitterHandle, c.twitterHandle ? `@${c.twitterHandle.replace(/^@/, "")}` : null, c.website, c.email, c.registrationNumber];
}

export interface SearchableLaunchRequest {
  id: string;
  charityName: string;
  charityId: string;
  charityEmail?: string | null;
  coinName: string;
  coinSymbol: string;
  creatorWallet: string;
}

// The charity, plus coin name, ticker (with or without $) and creator wallet
export function launchRequestSearchFields(r: SearchableLaunchRequest): Field[] {
  return [r.charityName, r.charityId, r.charityEmail, r.id, r.coinName, r.coinSymbol, `$${r.coinSymbol}`, r.creatorWallet];
}

export function filterBySearch<T>(items: T[] | undefined, fieldsOf: (item: T) => Field[], query: string): T[] {
  return (items ?? []).filter((item) => matchesSearch(fieldsOf(item), query));
}
