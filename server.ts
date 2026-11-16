import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface CatalogItem {
  category: string;
  name: string;
  price: string;
}

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'el-GR,el;q=0.9,en-US;q=0.8,en;q=0.7',
};

function extractStoreSlug(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length === 0) return null;
    for (const marker of ['restaurant', 'venue']) {
      const idx = parts.indexOf(marker);
      if (idx !== -1 && idx + 1 < parts.length) {
        return parts[idx + 1];
      }
    }
    return parts[parts.length - 1];
  } catch {
    return null;
  }
}

function formatPriceFromCents(cents: number, currency = '€'): string {
  const val = (cents / 100).toFixed(2).replace('.', ',');
  return `${val} ${currency}`;
}

function normalizePrice(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return formatPriceFromCents(raw);
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    const match = cleaned.match(/(\d+[.,]\d{1,2}\s*€|€\s*\d+[.,]\d{1,2}|\d+\s*€)/);
    return match ? match[1].trim() : cleaned;
  }
  return '';
}

function deduplicateItems(rows: CatalogItem[]): CatalogItem[] {
  const seen = new Set<string>();
  const out: CatalogItem[] = [];
  for (const row of rows) {
    const category = (row.category || 'Χωρίς Κατηγορία').trim();
    const name = (row.name || '').trim();
    const price = (row.price || '').trim();
    if (!name) continue;
    const key = `${category.toLowerCase()}::${name.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ category, name, price });
    }
  }
  return out;
}

function extractTextValue(field: unknown): string {
  if (typeof field === 'string') return field;
  if (Array.isArray(field) && field.length > 0 && typeof field[0] === 'object' && field[0] !== null) {
    const first = field[0] as Record<string, unknown>;
    if (typeof first.value === 'string') return first.value;
  }
  return '';
}

function parseWoltJsonPayload(data: unknown, depth = 0): CatalogItem[] {
  if (!data || typeof data !== 'object' || depth > 8) return [];
  const obj = data as Record<string, unknown>;
  const rows: CatalogItem[] = [];

  const itemsById = new Map<string, Record<string, unknown>>();
  if (Array.isArray(obj.items)) {
    for (const item of obj.items) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (rec.id) {
          itemsById.set(String(rec.id), rec);
        }
      }
    }
  }

  if (Array.isArray(obj.categories)) {
    for (const cat of obj.categories) {
      if (!cat || typeof cat !== 'object') continue;
      const catRec = cat as Record<string, unknown>;
      const catName =
        extractTextValue(catRec.name) || extractTextValue(catRec.title) || 'Χωρίς Κατηγορία';
      const catItems = Array.isArray(catRec.items)
        ? catRec.items
        : Array.isArray(catRec.item_ids)
          ? catRec.item_ids
          : [];

      for (const entry of catItems) {
        const itemObj =
          entry && typeof entry === 'object'
            ? (entry as Record<string, unknown>)
            : itemsById.get(String(entry));
        if (!itemObj) continue;

        const name = extractTextValue(itemObj.name) || extractTextValue(itemObj.title);
        const priceRaw = itemObj.formatted_price ?? itemObj.baseprice ?? itemObj.price;
        const price = normalizePrice(priceRaw);
        if (name) {
          rows.push({ category: catName.trim(), name: name.trim(), price });
        }
      }
    }
  }

  if (Array.isArray(obj.sections)) {
    for (const sec of obj.sections) {
      if (!sec || typeof sec !== 'object') continue;
      const secRec = sec as Record<string, unknown>;
      const secTitle =
        extractTextValue(secRec.title) || extractTextValue(secRec.name) || 'Χωρίς Κατηγορία';
      const secItems = Array.isArray(secRec.items) ? secRec.items : [];
      for (const entry of secItems) {
        if (!entry || typeof entry !== 'object') continue;
        const entryRec = entry as Record<string, unknown>;
        const inner =
          entryRec.item && typeof entryRec.item === 'object'
            ? (entryRec.item as Record<string, unknown>)
            : entryRec;
        const name =
          extractTextValue(inner.name) ||
          extractTextValue(inner.title) ||
          extractTextValue(entryRec.title);
        const priceRaw =
          inner.formatted_price ?? entryRec.formatted_price ?? inner.baseprice ?? inner.price;
        const price = normalizePrice(priceRaw);
        if (name) {
          rows.push({ category: secTitle.trim(), name: name.trim(), price });
        }
      }
    }
  }

  if (rows.length === 0) {
    for (const value of Object.values(obj)) {
      if (Array.isArray(value)) {
        for (const elem of value) {
          if (elem && typeof elem === 'object') {
            rows.push(...parseWoltJsonPayload(elem, depth + 1));
          }
        }
      } else if (value && typeof value === 'object') {
        rows.push(...parseWoltJsonPayload(value, depth + 1));
      }
    }
  }

  return deduplicateItems(rows);
}

async function scrapeWoltFast(url: string): Promise<{ items: CatalogItem[]; method: string }> {
  // 1. Try __NEXT_DATA__ or embedded JSON script tags from the page HTML
  try {
    const htmlRes = await fetch(url, {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(12000),
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const nextDataMatch = html.match(
        /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i,
      );
      if (nextDataMatch?.[1]) {
        const parsed = JSON.parse(nextDataMatch[1]);
        const items = parseWoltJsonPayload(parsed);
        if (items.length > 0) {
          return { items, method: 'HTML __NEXT_DATA__' };
        }
      }
    }
  } catch {
    // Fall through to API endpoints
  }

  // 2. Try Wolt public venue JSON endpoints using the extracted slug
  const slug = extractStoreSlug(url);
  if (slug) {
    const endpoints = [
      `https://consumer-api.wolt.com/order-xp/web/v1/pages/venue/slug/${encodeURIComponent(slug)}/dynamic/`,
      `https://restaurant-api.wolt.com/v4/venues/slug/${encodeURIComponent(slug)}/menu`,
    ];

    for (const endpoint of endpoints) {
      try {
        const apiRes = await fetch(endpoint, {
          headers: { ...DEFAULT_HEADERS, Accept: 'application/json' },
          signal: AbortSignal.timeout(12000),
        });
        if (apiRes.ok) {
          const json = await apiRes.json();
          const items = parseWoltJsonPayload(json);
          if (items.length > 0) {
            return { items, method: 'Wolt Public JSON API' };
          }
        }
      } catch {
        continue;
      }
    }
  }

  return { items: [], method: 'none' };
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/python-files', (_req, res) => {
    try {
      const appPy = fs.readFileSync(path.join(__dirname, 'app.py'), 'utf-8');
      const requirementsTxt = fs.readFileSync(path.join(__dirname, 'requirements.txt'), 'utf-8');
      res.json({ appPy, requirementsTxt });
    } catch (err) {
      res.status(500).json({ error: 'Αδυναμία ανάγνωσης των αρχείων Python.' });
    }
  });

  app.post('/api/scrape-wolt', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl || !rawUrl.includes('wolt.com')) {
      res.status(400).json({ error: 'Παρακαλώ εισάγετε ένα έγκυρο URL καταστήματος από το wolt.com.' });
      return;
    }

    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        res.status(400).json({ error: 'Μη έγκυρο πρωτόκολλο URL.' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Μη έγκυρη μορφή URL.' });
      return;
    }

    const { items, method } = await scrapeWoltFast(rawUrl);
    if (items.length === 0) {
      res.status(422).json({
        error:
          'Δεν ήταν δυνατή η αυτόματη εξαγωγή από τον cloud server (πιθανή δυναμική φόρτωση JavaScript ή προστασία IP από τη Wolt). Κατεβάστε και εκτελέστε το τοπικό app.py που χρησιμοποιεί Playwright Chromium.',
      });
      return;
    }

    res.json({ items, method });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
