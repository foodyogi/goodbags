/**
 * GoodBags policy: organizations whose main activity is political campaigning or lobbying are not
 * listed. They are left out of the seed directory, the admin X-handle sync list, the public directory
 * and API, the launch form search (local and Change API results) and the charity application.
 * Records already in the database are hidden (CHARITY_STATUS.EXCLUDED), never deleted, so any
 * token history stays intact.
 *
 * Matched by seed id, EIN, normalized name or X handle. Names match exactly after normalization
 * (case and punctuation ignored), so unrelated organizations with similar names are not caught.
 */
interface ExcludedOrganization {
  ids: string[];
  names: string[];
  eins: string[]; // digits only, IRS-confirmed; add no others
  handles: string[];
}

export const EXCLUDED_ORGANIZATIONS: ExcludedOrganization[] = [
  {
    ids: ["aclu"],
    names: ["ACLU", "American Civil Liberties Union", "American Civil Liberties Union Foundation", "ACLU Foundation"],
    eins: [
      "133871360", // American Civil Liberties Union Inc
      "136213516", // ACLU Foundation
    ],
    handles: ["ACLU"],
  },
  {
    ids: ["amnesty-international"],
    names: ["Amnesty International USA", "Amnesty International of the USA", "Amnesty International"],
    eins: ["520851555"], // Amnesty International of the USA
    handles: ["amnestyusa", "amnesty"],
  },
  {
    ids: ["human-rights-watch"],
    names: ["Human Rights Watch"],
    eins: ["132875808"], // Human Rights Watch
    handles: ["hrw"],
  },
  {
    ids: ["greenpeace"],
    names: ["Greenpeace", "Greenpeace USA", "Greenpeace Inc", "Greenpeace Fund", "Greenpeace International"],
    eins: [],
    handles: ["Greenpeace", "greenpeaceusa"],
  },
  {
    ids: ["350-org"],
    names: ["350.org", "350 org"],
    eins: [],
    handles: ["350"],
  },
  {
    ids: ["climate-action-network"],
    names: ["Climate Action Network", "Climate Action Network International"],
    eins: [],
    handles: ["CAN_int"],
  },
  {
    ids: ["naacp"],
    names: ["NAACP", "National Association for the Advancement of Colored People"],
    eins: [],
    handles: ["NAACP"],
  },
  {
    ids: ["splc"],
    names: ["Southern Poverty Law Center", "SPLC", "Southern Poverty Law Center Inc"],
    eins: ["630598743"], // Southern Poverty Law Center
    handles: ["splcenter"],
  },
  {
    ids: ["planned-parenthood"],
    names: ["Planned Parenthood", "Planned Parenthood Federation of America", "Planned Parenthood Action Fund"],
    eins: ["131644147"], // Planned Parenthood Federation of America
    handles: ["PPact", "PPFA"],
  },
];

export const EXCLUDED_LAUNCH_MESSAGE =
  "GoodBags does not list political advocacy organizations, so a coin can't be launched for this organization.";

export const EXCLUDED_ORGANIZATION_MESSAGE =
  "GoodBags does not list political advocacy organizations, so we can't accept this application. Thank you for your understanding.";

const normalizeName = (value: string | null | undefined) => (value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const digits = (value: string | null | undefined) => (value ?? "").replace(/\D/g, "");
const handleKey = (value: string | null | undefined) => (value ?? "").trim().replace(/^@/, "").toLowerCase();

const IDS = new Set(EXCLUDED_ORGANIZATIONS.flatMap((o) => o.ids));
const NAMES = new Set(EXCLUDED_ORGANIZATIONS.flatMap((o) => o.names.map(normalizeName)));
const EINS = new Set(EXCLUDED_ORGANIZATIONS.flatMap((o) => o.eins));
const HANDLES = new Set(EXCLUDED_ORGANIZATIONS.flatMap((o) => o.handles.map(handleKey)));

export interface OrganizationIdentity {
  id?: string | null;
  name?: string | null;
  ein?: string | null;
  registrationNumber?: string | null;
  twitterHandle?: string | null;
}

export function isExcludedOrganization(org: OrganizationIdentity): boolean {
  const ein = digits(org.ein ?? org.registrationNumber);
  return (
    (!!org.id && IDS.has(org.id)) ||
    (!!normalizeName(org.name) && NAMES.has(normalizeName(org.name))) ||
    (ein.length === 9 && EINS.has(ein)) ||
    (!!handleKey(org.twitterHandle) && HANDLES.has(handleKey(org.twitterHandle)))
  );
}

export function withoutExcludedOrganizations<T extends OrganizationIdentity>(orgs: T[]): T[] {
  return orgs.filter((org) => !isExcludedOrganization(org));
}
