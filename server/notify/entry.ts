// Entry requirements per country, with official links only (never links taken
// from a web search). The curated steps below are what EU/EEA passport holders
// need as tourists; other passports get a generic "check the rules" step. Either
// way, Claude adds a short web-checked note for the travellers' passport,
// because rules change.
import Anthropic from "@anthropic-ai/sdk";
import type { ChecklistStep } from "../../shared/items.js";
import { countryName } from "../../shared/countries.js";
import { addDays } from "../../shared/time.js";

// opensDaysBefore counts back from landing, or from take-off with opensFrom: "departure".
type Rule = Omit<ChecklistStep, "opensOn"> & { opensDaysBefore?: number; opensFrom?: "departure" };

const EU_EEA = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO CH".split(" "));

/** Curated for EU/EEA passports. */
export const ENTRY_RULES: Record<string, { name: string; steps: Rule[] }> = {
  NZ: {
    name: "New Zealand",
    steps: [
      { id: "nzeta", kind: "visa", label: "NZeTA + visitor levy (IVL)", url: "https://nzeta.immigration.govt.nz/", note: "Needed to board. Visa waiver for EU passports; allow up to 72h." },
      { id: "nztd", kind: "arrival", label: "NZ Traveller Declaration", url: "https://www.travellerdeclaration.govt.nz/", note: "Opens 24h before your flight.", opensDaysBefore: 1, opensFrom: "departure" },
    ],
  },
  AU: {
    name: "Australia",
    steps: [
      { id: "evisitor", kind: "visa", label: "eVisitor visa (subclass 651), free", url: "https://immi.homeaffairs.gov.au/visas/getting-a-visa/visa-listing/evisitor-651", note: "Needed to board. Apply online; usually approved within days." },
      { id: "arrival", kind: "arrival", label: "Arrival declaration", url: "https://www.abf.gov.au/entering-and-leaving-australia/crossing-the-border/at-the-border", note: "Passenger card or digital declaration, depending on airline.", opensDaysBefore: 3 },
    ],
  },
  JP: {
    name: "Japan",
    steps: [
      { id: "vjw", kind: "arrival", label: "Visit Japan Web (immigration + customs QR)", url: "https://vjw-lp.digital.go.jp/en/", note: "Visa-free 90 days for EU passports.", opensDaysBefore: 7 },
    ],
  },
  PH: {
    name: "Philippines",
    steps: [
      { id: "etravel", kind: "arrival", label: "eTravel registration", url: "https://etravel.gov.ph/", note: "Within 72h of arrival. Visa-free 30 days; bring an onward ticket.", opensDaysBefore: 3 },
    ],
  },
};

/** What to do, as a notification title. */
const ACTIONS: Record<string, string> = {
  nzeta: "Apply for your NZeTA for New Zealand",
  nztd: "Fill in the New Zealand Traveller Declaration",
  evisitor: "Apply for your Australia eVisitor visa (free)",
  vjw: "Fill in Visit Japan Web before you land",
  etravel: "Register on eTravel for the Philippines",
};
export function stepAction(country: string, step: ChecklistStep): string {
  if (step.id === "check") return `Check what you need to enter ${country}`;
  return ACTIONS[step.id] ?? (step.kind === "visa" ? `Apply for ${step.label} (${country})` : `Fill in the ${country} arrival card`);
}

/** Official foreign-ministry travel advice for a few passports; IATA's Travel Centre otherwise. */
const ADVICE: Record<string, { label: string; url: string }> = {
  ES: { label: "Spanish Foreign Ministry", url: "https://www.exteriores.gob.es/es/ServiciosAlCiudadano/Paginas/Recomendaciones-de-viaje.aspx" },
  GB: { label: "GOV.UK travel advice", url: "https://www.gov.uk/foreign-travel-advice" },
  US: { label: "US State Department", url: "https://travel.state.gov/content/travel/en/international-travel.html" },
  FR: { label: "France Diplomatie", url: "https://www.diplomatie.gouv.fr/fr/conseils-aux-voyageurs/" },
  DE: { label: "Auswärtiges Amt", url: "https://www.auswaertiges-amt.de/de/ReiseUndSicherheit/reise-und-sicherheitshinweise" },
  CA: { label: "travel.gc.ca", url: "https://travel.gc.ca/travelling/advisories" },
  AU: { label: "Smartraveller", url: "https://www.smartraveller.gov.au/destinations" },
};
const IATA = { label: "IATA Travel Centre", url: "https://www.iatatravelcentre.com/" };

function fallback(passport: string | null): Rule[] {
  const src = (passport && ADVICE[passport]) || IATA;
  return [{ id: "check", kind: "visa", label: `Check entry rules (${src.label})`, url: src.url, note: null }];
}

export function stepsFor(code: string, arrivalDate: string, passport: string | null, departureDate = arrivalDate): { name: string; steps: ChecklistStep[] } {
  const rule = passport && EU_EEA.has(passport) ? ENTRY_RULES[code] : undefined;
  const steps = (rule?.steps ?? fallback(passport)).map(({ opensDaysBefore, opensFrom, ...s }) => ({
    ...s,
    opensOn: opensDaysBefore != null ? addDays(opensFrom === "departure" ? departureDate : arrivalDate, -opensDaysBefore) : null,
  }));
  return { name: ENTRY_RULES[code]?.name ?? countryName(code), steps };
}

let client: Anthropic | null = null;

function who(n: number, passport: string | null) {
  const count = n === 1 ? "One traveller" : n === 2 ? "Two travellers" : `${n || "Some"} travellers`;
  return passport ? `${count} holding ${countryName(passport)} passports` : `${count} (passport country unknown; mention that visa rules depend on it)`;
}

/** ≤ ~40 words on anything the checklist misses, checked on the web. Null if nothing to add or no key. */
export async function entryNote({ country, arrivalDate, steps, passport, travellers }: {
  country: string;
  arrivalDate: string;
  steps: ChecklistStep[];
  passport: string | null;
  travellers: number;
}): Promise<string | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  client ??= new Anthropic();
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: `${who(travellers, passport)} arrive in ${country} as tourists on ${arrivalDate}. Our checklist: ${steps.map((s) => s.label).join("; ")}.
Search official sources. Reply in at most 40 words, plain text, no links: anything missing or changed versus the checklist (new e-visa/ETA, fees, passport validity). If the checklist is complete, reply exactly "Up to date."`,
    },
  ];
  for (let i = 0; i < 4; i++) {
    const res = await client.beta.messages.create({
      model: process.env.AGENT_MODEL || "claude-opus-5-5",
      max_tokens: 4000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 3 }],
      messages,
    });
    if (res.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
      continue;
    }
    if (res.stop_reason === "refusal") return null;
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
    return text ? text.slice(0, 400) : null;
  }
  return null;
}
