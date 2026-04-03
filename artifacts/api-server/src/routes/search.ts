import { Router } from "express";
import { logger } from "../lib/logger";

const router = Router();

interface MedicationResult {
  name: string;
  inn: string;
  dosage: string;
  quantity: string;
  manufacturer: string;
  country: string;
  price_original: number;
  currency: string;
  price_rub: number;
  source: string;
  in_stock: boolean;
  url: string;
}

interface ExchangeRates {
  uah_to_rub: number;
  egp_to_rub: number;
  try_to_rub: number;
  eur_to_rub: number;
  uzs_to_rub: number;
  byn_to_rub: number;
  kzt_to_rub: number;
  pln_to_rub: number;
  inr_to_rub: number;
  gel_to_rub: number;
  updated_at: string;
}

interface RawMedItem {
  name?: string;
  inn?: string;
  dosage?: string;
  quantity?: string;
  manufacturer?: string;
  country?: string;
  price_original?: number;
  currency?: string;
  in_stock?: boolean;
  url?: string;
}

async function getExchangeRates(): Promise<ExchangeRates> {
  try {
    const response = await fetch(
      "https://api.exchangerate-api.com/v4/latest/RUB",
      { signal: AbortSignal.timeout(5000) }
    );
    if (response.ok) {
      const data = (await response.json()) as { rates: Record<string, number> };
      const rubToUah = data.rates["UAH"] || 0;
      const rubToTry = data.rates["TRY"] || 0;
      const rubToEur = data.rates["EUR"] || 0;
      const rubToUzs = data.rates["UZS"] || 0;
      const rubToByn = data.rates["BYN"] || 0;
      const rubToKzt = data.rates["KZT"] || 0;
      const rubToPln = data.rates["PLN"] || 0;
      const rubToInr = data.rates["INR"] || 0;
      const rubToGel = data.rates["GEL"] || 0;
      return {
        uah_to_rub: rubToUah > 0 ? 1 / rubToUah : 1.8,
        egp_to_rub: 1.98,
        try_to_rub: rubToTry > 0 ? 1 / rubToTry : 2.8,
        eur_to_rub: rubToEur > 0 ? 1 / rubToEur : 105,
        uzs_to_rub: rubToUzs > 0 ? 1 / rubToUzs : 0.0077,
        byn_to_rub: rubToByn > 0 ? 1 / rubToByn : 29,
        kzt_to_rub: rubToKzt > 0 ? 1 / rubToKzt : 0.21,
        pln_to_rub: rubToPln > 0 ? 1 / rubToPln : 24,
        inr_to_rub: rubToInr > 0 ? 1 / rubToInr : 1.07,
        gel_to_rub: rubToGel > 0 ? 1 / rubToGel : 33,
        updated_at: new Date().toISOString(),
      };
    }
  } catch {
    // fall through to defaults
  }
  return {
    uah_to_rub: 1.8,
    egp_to_rub: 1.98,
    try_to_rub: 2.8,
    eur_to_rub: 105,
    uzs_to_rub: 0.0077,
    byn_to_rub: 29,
    kzt_to_rub: 0.21,
    pln_to_rub: 24,
    inr_to_rub: 1.07,
    gel_to_rub: 33,
    updated_at: new Date().toISOString(),
  };
}

interface NormalizedDrug {
  englishName: string; // English brand name or INN
  inn: string;         // International Non-proprietary Name in English
}

async function normalizeDrugQuery(
  query: string,
  baseUrl: string,
  apiKey: string
): Promise<NormalizedDrug> {
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o",
        messages: [
          {
            role: "user",
            content: `You are a pharmacist. The user is searching for a medication: "${query}".
Return ONLY a JSON object with two fields:
- "englishName": the English trade/brand name of this medication (e.g. "Nurofen", "Paracetamol", "Aspirin")
- "inn": the International Non-proprietary Name (INN) in English (e.g. "ibuprofen", "paracetamol", "acetylsalicylic acid")

Example: {"englishName":"Nurofen","inn":"ibuprofen"}
Return only the JSON, no other text.`,
          },
        ],
        max_completion_tokens: 100,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const text = data.choices?.[0]?.message?.content?.trim() ?? "";
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("No JSON in response");

    const parsed = JSON.parse(match[0]) as NormalizedDrug;
    if (!parsed.englishName && !parsed.inn) throw new Error("Missing fields");

    logger.info({ query, normalized: parsed }, "Drug name normalized");
    return parsed;
  } catch (err) {
    logger.warn({ query, err }, "Failed to normalize drug name, using original");
    return { englishName: query, inn: query };
  }
}

async function searchLikiUz(query: string): Promise<RawMedItem[]> {
  const url = `https://liki.uz/shop/search?query=${encodeURIComponent(query)}`;
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
        "Accept-Language": "ru-RU,ru;q=0.9",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      logger.warn({ status: response.status }, "liki.uz search failed");
      return [];
    }
    const html = await response.text();
    const results: RawMedItem[] = [];

    // Split into catalog-block sections
    const blocks = html.split('<div class="catalog-block">').slice(1);

    for (const block of blocks) {
      // Extract URL and name
      const titleMatch = block.match(/<div class="catalog-block__title"><a href="(https:\/\/liki\.uz\/shop\/[^"]+)"[^>]*>([^<]+)<\/a>/);
      if (!titleMatch) continue;
      // Skip pharmacy/city sub-links (they end with /pharmacy/...)
      if (titleMatch[1].includes("/pharmacy/")) continue;
      const productUrl = titleMatch[1];
      const name = titleMatch[2].trim();

      // Extract manufacturer
      const mfgMatch = block.match(/<div class="catalog-block__subtitle">([^<]+)<\/div>/);
      const manufacturer = mfgMatch ? mfgMatch[1].trim() : "";

      // Extract price from "от <span class="span">28 000</span> сум"
      const priceMatch = block.match(/<span class="span">([\d\s]+)<\/span>/);
      if (!priceMatch) continue;
      const price = parseInt(priceMatch[1].replace(/\s/g, ""), 10);
      if (!price || price <= 0) continue;

      // Extract dosage (e.g., "200 мг", "100 мг/5 мл", "0.5%")
      const dosageMatch = name.match(/[\d,]+\s*(?:мг|мкг|г|мл|%|МЕ|ME)(?:\/[\d,]+\s*(?:мг|мкг|г|мл))?/);
      const dosage = dosageMatch ? dosageMatch[0].trim() : "";

      // Extract quantity (e.g., "№20", "150 мл флакон")
      const qtyMatch = name.match(/(?:№\s*\d+|\d+\s*(?:шт|капс|таб|амп|фл|блист|саше))/i);
      const quantity = qtyMatch ? qtyMatch[0].trim() : "";

      results.push({
        name,
        inn: "",
        dosage,
        quantity,
        manufacturer,
        country: "Uzbekistan",
        currency: "UZS",
        price_original: price,
        in_stock: true,
        url: productUrl,
      });
    }

    logger.info({ query, count: results.length }, "liki.uz scrape results");
    return results.slice(0, 10);
  } catch (err) {
    logger.error({ err }, "liki.uz scrape error");
    return [];
  }
}

async function searchApteka103By(query: string): Promise<RawMedItem[]> {
  const url = `https://apteka.103.by/search/?q=${encodeURIComponent(query)}`;
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
        "Accept-Language": "ru-RU,ru;q=0.9",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      logger.warn({ status: response.status }, "apteka.103.by search failed");
      return [];
    }
    const html = await response.text();
    const results: RawMedItem[] = [];

    // Extract price_range + url pairs embedded in React hydration scripts
    // Pattern: "price_range":"6,15 — 8,44 р.","url":"https://apteka.103.by/{slug}/{details}/{mfg}/"
    const pattern = /"price_range":"([^"]+р\.)","url":"(https:\/\/apteka\.103\.by\/[^"]+)"/g;
    let match;
    const seen = new Set<string>();

    while ((match = pattern.exec(html)) !== null) {
      const priceRange = match[1]; // e.g. "6,15 — 8,44 р."
      const productUrl = match[2]; // e.g. "https://apteka.103.by/nalgezin/52346-tabletki-275-mg-n10/krka/"

      // Skip instruction pages and duplicates
      if (productUrl.includes("-instruktsiya") || seen.has(productUrl)) continue;
      seen.add(productUrl);

      // Parse minimum price from price_range (take first number, replace comma with dot)
      const priceMatch = priceRange.match(/([\d]+,[\d]+)/);
      if (!priceMatch) continue;
      const price = parseFloat(priceMatch[1].replace(",", "."));
      if (!price || price <= 0) continue;

      // Parse URL: /apteka.103.by/{drug_slug}/{sku}-{form}-{dosage}-n{qty}/{manufacturer}/
      const urlPath = productUrl.replace("https://apteka.103.by/", "").replace(/\/$/, "");
      const parts = urlPath.split("/");
      if (parts.length < 2) continue;

      const drugSlug = parts[0]; // e.g. "nurofen", "panadol-detskiy"
      const skuDetails = parts[1] || ""; // e.g. "41141-tabletki-500-mg-n12"
      const mfgSlug = parts[2] || ""; // e.g. "gsk_konsyumer"

      // Capitalize drug name from slug
      const drugName = drugSlug
        .split("-")
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");

      // Capitalize manufacturer
      const manufacturer = mfgSlug
        .split(/[-_]/)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");

      // Extract dosage (e.g., "500-mg" → "500 мг", "100-ml" → "100 мл")
      const dosageMatch = skuDetails.match(/(\d+(?:,\d+)?)\s*-?\s*(mg|ml|g|mcg|mkg)/i);
      const dosage = dosageMatch
        ? `${dosageMatch[1]} ${dosageMatch[2].toLowerCase().replace("mg", "мг").replace("ml", "мл").replace(/^g$/, "г").replace("mcg", "мкг").replace("mkg", "мкг")}`
        : "";

      // Extract quantity (e.g., "n12" → "N12", "n10" → "N10")
      const qtyMatch = skuDetails.match(/-n(\d+)/i);
      const quantity = qtyMatch ? `N${qtyMatch[1]}` : "";

      results.push({
        name: drugName,
        inn: "",
        dosage,
        quantity,
        manufacturer,
        country: "Belarus",
        currency: "BYN",
        price_original: price,
        in_stock: true,
        url: productUrl,
      });

      if (results.length >= 10) break;
    }

    logger.info({ query, count: results.length }, "apteka.103.by scrape results");
    return results;
  } catch (err) {
    logger.error({ err }, "apteka.103.by scrape error");
    return [];
  }
}

async function searchApteka103Kz(query: string): Promise<RawMedItem[]> {
  const url = `https://apteka.103.kz/search/?q=${encodeURIComponent(query)}`;
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
        "Accept-Language": "ru-RU,ru;q=0.9",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      logger.warn({ status: response.status }, "apteka.103.kz search failed");
      return [];
    }
    const html = await response.text();
    const results: RawMedItem[] = [];

    // Same structure as apteka.103.by but prices end with 〒 (U+3012, tenge symbol)
    // Numbers may use non-breaking spaces (U+00A0) as thousand separators
    const pattern = /"price_range":"([^"]+\u3012)","url":"(https:\/\/apteka\.103\.kz\/[^"]+)"/g;
    let match;
    const seen = new Set<string>();

    while ((match = pattern.exec(html)) !== null) {
      const priceRange = match[1];
      const productUrl = match[2];

      if (productUrl.includes("-instruktsiya") || seen.has(productUrl)) continue;
      seen.add(productUrl);

      // Parse minimum price: take first number before " — ", strip non-breaking spaces
      const minPart = priceRange.split("—")[0].trim().replace(/[\u00a0\s]/g, "");
      const price = parseFloat(minPart);
      if (!price || price < 10) continue;

      // Parse URL: /apteka.103.kz/{drug_slug}/{sku-or-underscore-slug}/{manufacturer}/
      const urlPath = productUrl.replace("https://apteka.103.kz/", "").replace(/\/$/, "");
      const parts = urlPath.split("/");
      if (parts.length < 2) continue;

      const drugSlug = parts[0];
      const skuDetails = parts[1] || "";
      const mfgSlug = parts[2] || "";

      // Drug name from slug (handles both dashes and underscores)
      const drugName = drugSlug
        .replace(/_/g, "-")
        .split("-")
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");

      const manufacturer = mfgSlug
        .replace(/_/g, "-")
        .split(/[-]/)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");

      // Dosage: handle both "200mg" (underscore format) and "200-mg" (dash format)
      const dosageMatch = skuDetails.match(/(\d+(?:[.,]\d+)?)\s*[-_]?\s*(mg|ml|g|mcg|mkg)(?:\b|_)/i);
      const dosage = dosageMatch
        ? `${dosageMatch[1]} ${dosageMatch[2].toLowerCase().replace("mg", "мг").replace("ml", "мл").replace(/^g$/, "г").replace("mcg", "мкг").replace("mkg", "мкг")}`
        : "";

      // Quantity: "n10", "_10" at end, or standalone number at end of slug
      const qtyMatch = skuDetails.match(/-n(\d+)/i) || skuDetails.match(/_(\d+)$/);
      const quantity = qtyMatch ? `N${qtyMatch[1]}` : "";

      results.push({
        name: drugName,
        inn: "",
        dosage,
        quantity,
        manufacturer,
        country: "Kazakhstan",
        currency: "KZT",
        price_original: price,
        in_stock: true,
        url: productUrl,
      });

      if (results.length >= 10) break;
    }

    logger.info({ query, count: results.length }, "apteka.103.kz scrape results");
    return results;
  } catch (err) {
    logger.error({ err }, "apteka.103.kz scrape error");
    return [];
  }
}

async function searchApteline(query: string): Promise<RawMedItem[]> {
  // Uses Luigi's Box search API embedded in apteline.pl (tracker 423055-508606)
  const apiUrl = `https://live.luigisbox.com/search?tracker_id=423055-508606&q=${encodeURIComponent(query)}&f[]=type:item&size=10`;
  try {
    const response = await fetch(apiUrl, {
      headers: {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      logger.warn({ status: response.status }, "apteline.pl Luigi's Box API failed");
      return [];
    }
    const data = (await response.json()) as {
      results?: {
        hits?: Array<{
          attributes?: Record<string, unknown>;
        }>;
      };
    };
    const hits = data?.results?.hits || [];
    const results: RawMedItem[] = [];

    for (const hit of hits) {
      const attrs = hit.attributes || {};
      const title = (attrs["title"] as string) || "";
      if (!title) continue;

      const priceAmount = attrs["price_amount"] as number | undefined;
      if (!priceAmount || priceAmount <= 0) continue;

      const webUrls = (attrs["web_url"] as string[]) || [];
      const productUrl = webUrls[0] || "";
      const substancja = ((attrs["Substancja czynna"] as string[]) || [])[0] || "";
      const brand = ((attrs["brand"] as string[]) || [])[0] || "";

      // Extract dosage from title (e.g. "400 mg", "200 mg/5 ml")
      const dosageMatch = title.match(/(\d+(?:[,\.]\d+)?)\s*(mg|ml|g|mcg)(?:\/(\d+(?:[,\.]\d+)?)\s*(mg|ml|g))?/i);
      const dosage = dosageMatch
        ? dosageMatch[3]
          ? `${dosageMatch[1]} ${dosageMatch[2].toLowerCase()}/${dosageMatch[3]} ${dosageMatch[4]?.toLowerCase()}`
          : `${dosageMatch[1]} ${dosageMatch[2].toLowerCase().replace("mg","мг").replace("ml","мл").replace(/^g$/,"г").replace("mcg","мкг")}`
        : "";

      // Extract quantity from title (e.g. "30 kapsułek", "48 tabletek", "100 ml")
      const qtyMatch = title.match(/,\s*(\d+)\s*(?:kapsułek|tabletek|szt|sztuk|tabl|kaps|ml|g)\.?/i);
      const quantity = qtyMatch ? `N${qtyMatch[1]}` : "";

      const manufacturer = brand;

      results.push({
        name: title,
        inn: substancja,
        dosage,
        quantity,
        manufacturer,
        country: "Poland",
        currency: "PLN",
        price_original: priceAmount,
        in_stock: true,
        url: productUrl,
      });
    }

    logger.info({ query, count: results.length }, "apteline.pl search results");
    return results;
  } catch (err) {
    logger.error({ err }, "apteline.pl scrape error");
    return [];
  }
}

async function searchSingleSite(
  query: string,
  site: "tabletki" | "egypt" | "turkey" | "germany" | "uzbekistan" | "belarus" | "kazakhstan" | "poland" | "india" | "georgia",
  baseUrl: string,
  apiKey: string
): Promise<RawMedItem[]> {
  // Uzbekistan: use direct HTML scraper (no AI needed)
  if (site === "uzbekistan") {
    return searchLikiUz(query);
  }
  // Belarus: use direct HTML scraper (no AI needed)
  if (site === "belarus") {
    return searchApteka103By(query);
  }
  // Kazakhstan: use direct HTML scraper (no AI needed)
  if (site === "kazakhstan") {
    return searchApteka103Kz(query);
  }
  // Poland: use Luigi's Box API embedded in apteline.pl
  if (site === "poland") {
    return searchApteline(query);
  }

  const siteConfig = {
    tabletki: {
      domain: "tabletki.ua",
      currency: "UAH",
      country: "Ukraine",
    },
    egypt: {
      domain: "dwaprices.com",
      currency: "EGP",
      country: "Egypt",
    },
    turkey: {
      domain: "ilacabak.com",
      currency: "TRY",
      country: "Turkey",
    },
    germany: {
      domain: "medpex.de",
      currency: "EUR",
      country: "Germany",
    },
    uzbekistan: {
      domain: "liki.uz",
      currency: "UZS",
      country: "Uzbekistan",
    },
    india: {
      domain: "1mg.com",
      currency: "INR",
      country: "India",
    },
    georgia: {
      domain: "aversi.ge",
      currency: "GEL",
      country: "Georgia",
    },
  };

  const cfg = siteConfig[site];

  const prompt = site === "tabletki"
    ? `Go to tabletki.ua and search for "${query}". Find current prices in UAH. Return a JSON array where each item has: name (string), inn (active ingredient), dosage (string), quantity (string), manufacturer (string), price_original (number in UAH, use minimum if range), in_stock (boolean), url (string from tabletki.ua). Return only the JSON array, no explanation.`
    : site === "egypt"
    ? `Go to dwaprices.com and search for "${query}". Local brand names may differ (e.g. Brufen for ibuprofen). Open each product page you find. CRITICAL RULES for dwaprices.com: (1) Each product page shows a price history table — ALWAYS take the FIRST row (most recent date) as the current price. (2) NEVER return price_original as 0 or null — if you see a price number on the page, use it. (3) The price is always in EGP (Egyptian Pounds) and will be a positive number. Return a JSON array where each item has: name (string in English), inn (active ingredient in English), dosage (string), quantity (string), manufacturer (string), price_original (positive EGP number from the most recent price row — REQUIRED), in_stock (boolean), url (string from dwaprices.com). Return only the JSON array, no explanation.`
    : site === "turkey"
    ? `Go to ilacabak.com and search for "${query}". Local brand names may differ (e.g. Brufen for ibuprofen). Find ALL matching products across ALL dosages and package sizes — do not stop at the first result. Return every dosage variant (e.g. 25mg, 50mg, 100mg, 200mg, 300mg) as a separate item. Return a JSON array where each item has: name (string in English), inn (active ingredient in English), dosage (string), quantity (string), manufacturer (string), price_original (TRY number — required, non-zero), in_stock (boolean), url (string from ilacabak.com). Return only the JSON array, no explanation.`
    : site === "germany"
    ? `Go to medpex.de and search for "${query}". Find all matching products with current prices in EUR. Return a JSON array where each item has: name (string in English), inn (active ingredient in English), dosage (string), quantity (string), manufacturer (string), price_original (EUR number — required, non-zero), in_stock (boolean), url (string from medpex.de). Return only the JSON array, no explanation.`
    : site === "india"
    ? `Search on www.1mg.com for the medication "${query}" and its generic equivalents. On 1mg.com, open the search results page and click on individual product listings to find prices in INR (₹). Look for tablets, capsules, suspensions with different dosages. Indian brand names may differ from international names (e.g. ibuprofen is sold as Brufen, Combiflam, Ibugesic, Sumo etc.). Find at least 3-5 products with prices. Return a JSON array where each item has: name (full product name from 1mg.com), inn (active ingredient in English), dosage (e.g. "400 mg"), quantity (e.g. "10 Tablet"), manufacturer (company name), price_original (price in INR as a number, e.g. 45.50), in_stock (true), url (full URL of the product page on 1mg.com). Return only the JSON array, no explanation.`
    : site === "georgia"
    ? `Go to www.aversi.ge and search for the medication "${query}". Aversi is the main pharmacy chain in Georgia. The site is in Georgian/Russian. Search for the drug and find products with prices in GEL (Georgian Lari, ₾). Different brands and dosages may be listed. Return a JSON array where each item has: name (product name), inn (active ingredient in English), dosage (e.g. "400 mg"), quantity (e.g. "10 tablets"), manufacturer (company name), price_original (price in GEL as a number, e.g. 12.50), in_stock (true), url (full URL of the product page on aversi.ge or the search results page). Return only the JSON array, no explanation.`
    : `Go to https://arzonapteka.uz/ru/choose-pharmacy and find the medication "${query}". On this page there is a search box at the top — type "${query}" in it and wait for results. You will see a list of pharmacies with prices in UZS (Uzbek Som). Pick up to 3 different price entries. Return a JSON array where each item has: name (drug name as shown), inn (active ingredient in English), dosage (string), quantity (string), manufacturer (string or "Unknown"), price_original (positive UZS number — required), in_stock (true), url ("https://arzonapteka.uz/ru/choose-pharmacy"). If nothing found, return []. Return only the JSON array, no explanation.`;

  const requestUrl = `${baseUrl}/responses`;
  logger.info({ site, promptLength: prompt.length }, "Sending AI search request");

  try {
    const response = await fetch(requestUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o",
        tools: [{ type: "web_search_preview" }],
        input: prompt,
      }),
      signal: AbortSignal.timeout(55000),
    });

    if (!response.ok) {
      const errBody = await response.text();
      logger.error({ status: response.status, site, errBody }, "AI search HTTP error");
      return [];
    }

    const data = (await response.json()) as {
      output?: Array<{
        type: string;
        content?: Array<{ type: string; text?: string }>;
      }>;
      error?: { message: string };
    };

    if (data.error) {
      logger.error({ site, error: data.error }, "AI search API error");
      return [];
    }

    if (!data.output) {
      logger.warn({ site, data }, "AI response has no output field");
      return [];
    }

    logger.info({ site, outputTypes: data.output.map(o => o.type) }, "AI response received");

    const messageOutput = data.output.find((o) => o.type === "message");
    if (!messageOutput?.content) {
      logger.warn({ site }, "No message output in AI response");
      return [];
    }

    const textContent = messageOutput.content.find((c) => c.type === "output_text" || c.type === "text");
    const text = textContent?.text;
    if (!text) {
      logger.warn({ site, contentTypes: messageOutput.content.map(c => c.type) }, "No text in AI message content");
      return [];
    }

    logger.info({ site, textPreview: text.substring(0, 200) }, "AI text response");

    const jsonMatch = text.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      logger.warn({ site, text: text.substring(0, 300) }, "No JSON array found in AI response");
      return [];
    }

    const parsed = JSON.parse(jsonMatch[0]) as RawMedItem[];
    if (!Array.isArray(parsed)) return [];

    return parsed
      .map((item) => ({
        ...item,
        country: item.country || cfg.country,
        currency: item.currency || cfg.currency,
      }))
      .filter(
        (item) =>
          item.name &&
          item.price_original !== undefined &&
          Number(item.price_original) > 0 &&
          item.in_stock !== false
      );
  } catch (err) {
    logger.error({ site, err }, "AI search threw exception");
    return [];
  }
}

async function searchWithAI(query: string): Promise<RawMedItem[]> {
  const baseUrl = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ?? "https://api.openai.com/v1";
  const apiKey = process.env.OPENAI_API_KEY ?? process.env.AI_INTEGRATIONS_OPENAI_API_KEY;

  if (!apiKey) return [];

  // First normalize the query to English/INN — needed for egyptiandrugstore.com which only supports English
  const normalized = await normalizeDrugQuery(query, baseUrl, apiKey);
  const englishQuery = normalized.englishName || normalized.inn || query;

  // tabletki.ua handles Ukrainian/Russian/English — use original query
  // egyptiandrugstore.com needs English — use both brand name and INN for better matching
  const egyptQuery = normalized.englishName && normalized.inn
    ? `${normalized.englishName} ${normalized.inn}`
    : englishQuery;

  // For Uzbekistan/Belarus/Kazakhstan: prefer Russian name first (sites are Russian-language)
  // For Poland/India: use English name
  const uzbekQuery = query;
  const belarusQuery = query;
  const kazakhstanQuery = query;
  const polandQuery = englishQuery;
  const indiaQuery = englishQuery;
  const georgiaQuery = englishQuery;

  const [tablekiResults, egyptResults, turkeyResults, germanyResults, uzbekistanResults, belarusResults, kazakhstanResults, polandResults, indiaResults, georgiaResults] = await Promise.all([
    searchSingleSite(query, "tabletki", baseUrl, apiKey),
    searchSingleSite(egyptQuery, "egypt", baseUrl, apiKey),
    searchSingleSite(englishQuery, "turkey", baseUrl, apiKey),
    searchSingleSite(englishQuery, "germany", baseUrl, apiKey),
    searchSingleSite(uzbekQuery, "uzbekistan", baseUrl, apiKey),
    searchSingleSite(belarusQuery, "belarus", baseUrl, apiKey),
    searchSingleSite(kazakhstanQuery, "kazakhstan", baseUrl, apiKey),
    searchSingleSite(polandQuery, "poland", baseUrl, apiKey),
    searchSingleSite(indiaQuery, "india", baseUrl, apiKey),
    searchSingleSite(georgiaQuery, "georgia", baseUrl, apiKey),
  ]);

  return [...tablekiResults, ...egyptResults, ...turkeyResults, ...germanyResults, ...uzbekistanResults, ...belarusResults, ...kazakhstanResults, ...polandResults, ...indiaResults, ...georgiaResults];
}

router.get("/search", async (req, res) => {
  const query = (req.query["q"] as string)?.trim();

  if (!query) {
    res
      .status(400)
      .json({ error: "bad_request", message: "Query parameter 'q' is required" });
    return;
  }

  try {
    const [rates, rawItems] = await Promise.all([
      getExchangeRates(),
      searchWithAI(query),
    ]);

    const results: MedicationResult[] = rawItems.map((item) => {
      const currency = item.currency === "EGP" ? "EGP" : item.currency === "TRY" ? "TRY" : item.currency === "EUR" ? "EUR" : item.currency === "UZS" ? "UZS" : item.currency === "BYN" ? "BYN" : item.currency === "KZT" ? "KZT" : item.currency === "PLN" ? "PLN" : item.currency === "INR" ? "INR" : item.currency === "GEL" ? "GEL" : "UAH";
      const rate = currency === "UAH" ? rates.uah_to_rub : currency === "EGP" ? rates.egp_to_rub : currency === "TRY" ? rates.try_to_rub : currency === "UZS" ? rates.uzs_to_rub : currency === "BYN" ? rates.byn_to_rub : currency === "KZT" ? rates.kzt_to_rub : currency === "PLN" ? rates.pln_to_rub : currency === "INR" ? rates.inr_to_rub : currency === "GEL" ? rates.gel_to_rub : rates.eur_to_rub;
      const priceOriginal = Number(item.price_original) || 0;
      const country = item.country || (currency === "UAH" ? "Ukraine" : currency === "EGP" ? "Egypt" : currency === "TRY" ? "Turkey" : currency === "UZS" ? "Uzbekistan" : currency === "BYN" ? "Belarus" : currency === "KZT" ? "Kazakhstan" : currency === "PLN" ? "Poland" : currency === "INR" ? "India" : currency === "GEL" ? "Georgia" : "Germany");
      const source = currency === "UAH" ? "tabletki.ua" : currency === "EGP" ? "dwaprices.com" : currency === "TRY" ? "ilacabak.com" : currency === "UZS" ? "liki.uz" : currency === "BYN" ? "apteka.103.by" : currency === "KZT" ? "apteka.103.kz" : currency === "PLN" ? "apteline.pl" : currency === "INR" ? "1mg.com" : currency === "GEL" ? "aversi.ge" : "medpex.de";
      const fallbackUrl = currency === "UAH"
        ? `https://tabletki.ua/search/?q=${encodeURIComponent(query)}`
        : currency === "EGP"
        ? `https://dwaprices.com/search.php?q=${encodeURIComponent(query)}`
        : currency === "TRY"
        ? `https://ilacabak.com/arama/${encodeURIComponent(query)}`
        : currency === "UZS"
        ? `https://liki.uz/shop/search?query=${encodeURIComponent(query)}`
        : currency === "BYN"
        ? `https://apteka.103.by/search/?q=${encodeURIComponent(query)}`
        : currency === "KZT"
        ? `https://apteka.103.kz/search/?q=${encodeURIComponent(query)}`
        : currency === "PLN"
        ? `https://apteline.pl/catalogsearch/result?q=${encodeURIComponent(query)}`
        : currency === "INR"
        ? `https://www.1mg.com/search/all?name=${encodeURIComponent(query)}`
        : currency === "GEL"
        ? `https://www.aversi.ge/ru/search/?q=${encodeURIComponent(query)}`
        : `https://www.medpex.de/search?query=${encodeURIComponent(query)}`;
      return {
        name: item.name || query,
        inn: item.inn || query,
        dosage: item.dosage || "—",
        quantity: item.quantity || "—",
        manufacturer: item.manufacturer || "Unknown",
        country,
        price_original: priceOriginal,
        currency,
        price_rub: Math.round(priceOriginal * rate),
        source,
        in_stock: item.in_stock !== false,
        url: item.url || fallbackUrl,
      };
    });

    res.json({
      query,
      results,
      exchange_rates: rates,
      searched_at: new Date().toISOString(),
    });
  } catch {
    res.status(500).json({
      error: "internal_error",
      message: "Failed to search medications",
    });
  }
});

router.get("/exchange-rates", async (_req, res) => {
  try {
    const rates = await getExchangeRates();
    res.json(rates);
  } catch {
    res.status(500).json({
      error: "internal_error",
      message: "Failed to get exchange rates",
    });
  }
});

export default router;
