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
      return {
        uah_to_rub: rubToUah > 0 ? 1 / rubToUah : 1.8,
        egp_to_rub: 1.98,
        try_to_rub: rubToTry > 0 ? 1 / rubToTry : 2.8,
        eur_to_rub: rubToEur > 0 ? 1 / rubToEur : 105,
        uzs_to_rub: rubToUzs > 0 ? 1 / rubToUzs : 0.0077,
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

async function searchSingleSite(
  query: string,
  site: "tabletki" | "egypt" | "turkey" | "germany" | "uzbekistan",
  baseUrl: string,
  apiKey: string
): Promise<RawMedItem[]> {
  // Uzbekistan: use direct HTML scraper (no AI needed)
  if (site === "uzbekistan") {
    return searchLikiUz(query);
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

  // For Uzbekistan: prefer Russian name first (site is Russian-language), fall back to English/INN
  const uzbekQuery = query;

  const [tablekiResults, egyptResults, turkeyResults, germanyResults, uzbekistanResults] = await Promise.all([
    searchSingleSite(query, "tabletki", baseUrl, apiKey),
    searchSingleSite(egyptQuery, "egypt", baseUrl, apiKey),
    searchSingleSite(englishQuery, "turkey", baseUrl, apiKey),
    searchSingleSite(englishQuery, "germany", baseUrl, apiKey),
    searchSingleSite(uzbekQuery, "uzbekistan", baseUrl, apiKey),
  ]);

  return [...tablekiResults, ...egyptResults, ...turkeyResults, ...germanyResults, ...uzbekistanResults];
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
      const currency = item.currency === "EGP" ? "EGP" : item.currency === "TRY" ? "TRY" : item.currency === "EUR" ? "EUR" : item.currency === "UZS" ? "UZS" : "UAH";
      const rate = currency === "UAH" ? rates.uah_to_rub : currency === "EGP" ? rates.egp_to_rub : currency === "TRY" ? rates.try_to_rub : currency === "UZS" ? rates.uzs_to_rub : rates.eur_to_rub;
      const priceOriginal = Number(item.price_original) || 0;
      const country = item.country || (currency === "UAH" ? "Ukraine" : currency === "EGP" ? "Egypt" : currency === "TRY" ? "Turkey" : currency === "UZS" ? "Uzbekistan" : "Germany");
      const source = currency === "UAH" ? "tabletki.ua" : currency === "EGP" ? "dwaprices.com" : currency === "TRY" ? "ilacabak.com" : currency === "UZS" ? "liki.uz" : "medpex.de";
      const fallbackUrl = currency === "UAH"
        ? `https://tabletki.ua/search/?q=${encodeURIComponent(query)}`
        : currency === "EGP"
        ? `https://dwaprices.com/search.php?q=${encodeURIComponent(query)}`
        : currency === "TRY"
        ? `https://ilacabak.com/arama/${encodeURIComponent(query)}`
        : currency === "UZS"
        ? `https://liki.uz/shop/search?query=${encodeURIComponent(query)}`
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
