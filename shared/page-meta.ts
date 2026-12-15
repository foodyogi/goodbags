// Title and description for each public page. The build writes them into that page's static HTML
// (script/prerender.ts) so crawlers that don't run JavaScript see them, and the browser sets the
// same title when you navigate (client/src/App.tsx). "/" matches client/index.html.
import { NEW_LAUNCH_CHARITY_RANGE } from "./feeSplit";

export interface PageMeta {
  title: string;
  description: string;
}

export const DEFAULT_TITLE = "GoodBags: Charity fundraising, built into the token";

export const PAGE_META: Record<string, PageMeta> = {
  "/": {
    title: DEFAULT_TITLE,
    description: `Launch a Solana coin on Bags.fm with a charity's share written into its fee split. ${NEW_LAUNCH_CHARITY_RANGE} of the coin's shared trading fees go to a registered nonprofit, claimed on-chain and checkable by anyone on Solscan.`,
  },
  "/how-it-works": {
    title: "How It Works: Launch a Charity Coin on Solana | GoodBags",
    description: "How GoodBags works: choose an onboarded charity, set your donation, launch on Solana through Bags.fm, and track the charity's share of trading fees on-chain.",
  },
  "/features": {
    title: "Features: Charity Fundraising Infrastructure on Solana | GoodBags",
    description: "Everything GoodBags offers: charity coin launches on Bags.fm, on-chain fee splits, verified charities, impact tracking, leaderboards and widgets.",
  },
  "/faq": {
    title: "FAQ: Charity Coins, Fee Splits and Payouts | GoodBags",
    description: "Answers to common questions about GoodBags: launching a charity coin, how the fee split works, and how charities are paid.",
  },
  "/charities": {
    title: "Charity Directory: Nonprofits You Can Support | GoodBags",
    description: "Browse the charities you can launch a GoodBags coin for. Onboarded charities claim their share of fees on Bags.fm with their X account or Solana wallet.",
  },
  "/food-yoga-international": {
    title: "Food Yoga International (formerly Food For Life Global) | GoodBags",
    description: "Food Yoga International, formerly Food For Life Global, is an onboarded GoodBags charity. Launch a coin that shares its trading fees with plant-based food relief.",
  },
  "/terms": {
    title: "Terms of Service | GoodBags",
    description: "The terms that apply when you use GoodBags to launch or trade charity coins on Solana.",
  },
  "/privacy": {
    title: "Privacy Policy | GoodBags",
    description: "What GoodBags collects, why, and how it is stored and protected.",
  },
  "/help": {
    title: "Help and Support | GoodBags",
    description: "Guides and answers for using GoodBags, and how to reach the support team.",
  },
};

/** "/faq/" and "/faq" are the same page (one trailing slash, as the client router accepts). */
export function normalizePath(p: string): string {
  const clean = p.split(/[?#]/)[0] || "/";
  return clean.length > 1 ? clean.replace(/\/$/, "") : "/";
}

/** File name of a page's static HTML inside dist/prerender ("/" -> "index.html"). */
export function prerenderFileName(route: string): string {
  return route === "/" ? "index.html" : `${route.slice(1).replace(/\//g, "__")}.html`;
}
