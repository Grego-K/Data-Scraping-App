import { useEffect, useMemo, useState, type FormEvent } from 'react';
import * as XLSX from 'xlsx';
import {
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Search,
  Terminal,
} from 'lucide-react';

interface CatalogItem {
  category: string;
  name: string;
  price: string;
}

type ActiveTab = 'extractor' | 'code' | 'setup';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('extractor');
  const [urlInput, setUrlInput] = useState('');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [extractMethod, setExtractMethod] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [appPyCode, setAppPyCode] = useState('');
  const [requirementsTxt, setRequirementsTxt] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/python-files')
      .then((res) => res.json())
      .then((data) => {
        if (typeof data.appPy === 'string') setAppPyCode(data.appPy);
        if (typeof data.requirementsTxt === 'string') setRequirementsTxt(data.requirementsTxt);
      })
      .catch(() => {
        // Ignore initial fetch errors gracefully
      });
  }, []);

  const categories = useMemo(() => {
    const unique = Array.from(new Set(items.map((item) => item.category))).sort((a, b) =>
      a.localeCompare(b, 'el'),
    );
    return unique;
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const catMatch = selectedCategory === 'all' || item.category === selectedCategory;
      const textMatch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q);
      return catMatch && textMatch;
    });
  }, [items, selectedCategory, searchQuery]);

  function triggerDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  function handleDownloadAppPy() {
    if (!appPyCode) return;
    const blob = new Blob([appPyCode], { type: 'text/x-python;charset=utf-8' });
    triggerDownload(blob, 'app.py');
  }

  function handleDownloadRequirements() {
    if (!requirementsTxt) return;
    const blob = new Blob([requirementsTxt], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, 'requirements.txt');
  }

  async function handleCopy(text: string, id: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // Clipboard blocked
    }
  }

  async function handleExtractSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned || !cleaned.includes('wolt.com')) {
      setErrorMsg('Παρακαλώ εισάγετε ένα έγκυρο URL καταστήματος από το wolt.com.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    setSelectedCategory('all');
    setSearchQuery('');

    try {
      const res = await fetch('/api/scrape-wolt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: cleaned }),
      });
      const data = await res.json();
      if (!res.ok) {
        setItems([]);
        setExtractMethod('');
        setErrorMsg(data.error || 'Αποτυχία εξαγωγής καταλόγου.');
      } else {
        setItems(Array.isArray(data.items) ? data.items : []);
        setExtractMethod(data.method || '');
      }
    } catch {
      setItems([]);
      setErrorMsg('Σφάλμα επικοινωνίας με τον διακομιστή.');
    } finally {
      setIsLoading(false);
    }
  }

  function handleExportCsv() {
    if (items.length === 0) return;
    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const header = ['Κατηγορία', 'Όνομα Προϊόντος', 'Τιμή'].map(escapeCsv).join(',');
    const rows = items.map((r) =>
      [r.category, r.name, r.price].map((cell) => escapeCsv(cell)).join(','),
    );
    const csvContent = '\uFEFF' + [header, ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    triggerDownload(blob, 'wolt_catalog.csv');
  }

  function handleExportExcel() {
    if (items.length === 0) return;
    const sheetRows = items.map((r) => ({
      Κατηγορία: r.category,
      'Όνομα Προϊόντος': r.name,
      Τιμή: r.price,
    }));
    const worksheet = XLSX.utils.json_to_sheet(sheetRows);
    worksheet['!cols'] = [{ wch: 28 }, { wch: 44 }, { wch: 14 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Κατάλογος Wolt');
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    triggerDownload(blob, 'wolt_catalog.xlsx');
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('extractor');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Wolt Catalog Studio
          </a>

          <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('extractor')}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'extractor'
                  ? 'border-sky-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Ζωντανή Εξαγωγή
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('code')}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'code'
                  ? 'border-sky-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Κώδικας app.py
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('setup')}
              className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'setup'
                  ? 'border-sky-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Οδηγίες Εγκατάστασης
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={handleDownloadAppPy}
              disabled={!appPyCode}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              Λήψη app.py
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-8">
        {activeTab === 'extractor' && (
          <div className="space-y-6">
            <div className="max-w-2xl">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 text-balance">
                Εξαγωγή Καταλόγου Καταστήματος Wolt
              </h1>
              <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                Επικολλήστε το URL ενός καταστήματος Wolt για άμεση εξαγωγή κατηγοριών, προϊόντων και
                τιμών σε CSV ή Excel (.xlsx). Για πλήρη υποστήριξη dynamic scroll σε μεγάλα
                καταστήματα, εκτελέστε το τοπικό{' '}
                <button
                  type="button"
                  onClick={() => setActiveTab('code')}
                  className="font-mono text-sky-700 underline underline-offset-2 hover:text-sky-800 cursor-pointer"
                >
                  app.py
                </button>{' '}
                με Streamlit και Playwright.
              </p>
            </div>

            {/* URL Form */}
            <form
              onSubmit={handleExtractSubmit}
              className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row gap-3"
            >
              <label htmlFor="wolt-url" className="sr-only">
                Wolt Store URL
              </label>
              <input
                id="wolt-url"
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://wolt.com/el/grc/athens/restaurant/..."
                className="flex-1 min-w-0 px-3.5 py-2.5 text-sm font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600/20 focus:border-sky-600"
              />
              <button
                type="submit"
                disabled={isLoading}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                {isLoading ? 'Εξαγωγή...' : 'Εξαγωγή Καταλόγου'}
              </button>
            </form>

            {/* Error State */}
            {errorMsg && (
              <div
                role="alert"
                className="bg-white border border-red-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-red-700">Αδυναμία εξαγωγής από web</p>
                  <p className="text-sm text-slate-600">{errorMsg}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('code')}
                  className="px-4 py-2 text-sm font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Προβολή app.py
                </button>
              </div>
            )}

            {/* Loading Skeleton */}
            {isLoading && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <div className="h-4 w-48 bg-slate-200 rounded animate-pulse" />
                  <div className="h-4 w-24 bg-slate-200 rounded animate-pulse" />
                </div>
                <div className="divide-y divide-slate-100">
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div key={idx} className="px-4 h-11 flex items-center gap-6">
                      <div className="h-3.5 w-32 bg-slate-100 rounded animate-pulse" />
                      <div className="h-3.5 flex-1 bg-slate-100 rounded animate-pulse" />
                      <div className="h-3.5 w-16 bg-slate-100 rounded animate-pulse" />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Populated Data Grid */}
            {!isLoading && items.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600 tabular-nums">
                    <span className="font-semibold text-slate-900">
                      {items.length} προϊόντα
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{categories.length} κατηγορίες</span>
                    {extractMethod && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{extractMethod}</span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="relative">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Αναζήτηση προϊόντος..."
                        className="pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600"
                      />
                    </div>

                    <select
                      aria-label="Φιλτράρισμα ανά κατηγορία"
                      value={selectedCategory}
                      onChange={(e) => setSelectedCategory(e.target.value)}
                      className="px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-sky-600"
                    >
                      <option value="all">Όλες οι κατηγορίες</option>
                      {categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={handleExportCsv}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <FileText className="w-4 h-4 text-slate-500" />
                      Λήψη CSV
                    </button>

                    <button
                      type="button"
                      onClick={handleExportExcel}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4" />
                      Λήψη Excel (.xlsx)
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
                  <table className="w-full text-left border-collapse">
                    <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                      <tr>
                        <th className="py-2.5 px-4 text-xs font-semibold text-slate-600">
                          Κατηγορία
                        </th>
                        <th className="py-2.5 px-4 text-xs font-semibold text-slate-600">
                          Όνομα Προϊόντος
                        </th>
                        <th className="py-2.5 px-4 text-xs font-semibold text-slate-600 text-right">
                          Τιμή
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {filteredItems.map((item, idx) => (
                        <tr
                          key={`${item.category}-${item.name}-${idx}`}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                            {item.category}
                          </td>
                          <td className="py-2.5 px-4 font-medium text-slate-900">{item.name}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                            {item.price || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Empty State */}
            {!isLoading && items.length === 0 && !errorMsg && (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
                <p className="text-base font-semibold text-slate-900">
                  Έτοιμο για εξαγωγή καταλόγου
                </p>
                <p className="mt-1.5 text-sm text-slate-600 max-w-lg mx-auto">
                  Εισάγετε έναν σύνδεσμο καταστήματος από το wolt.com παραπάνω για να δείτε τον
                  πίνακα με τις στήλες Κατηγορία, Όνομα Προϊόντος και Τιμή, ή μεταβείτε στον
                  πλήρη κώδικα Python (Streamlit + Playwright) για τοπική εκτέλεση.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setActiveTab('code')}
                    className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Προβολή Κώδικα Python (app.py)
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('setup')}
                    className="px-4 py-2 text-sm font-medium text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Οδηγίες Τοπικής Εκτέλεσης
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'code' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                  Ενιαίο Αρχείο Python (app.py)
                </h1>
                <p className="mt-1 text-sm text-slate-600">
                  Περιλαμβάνει Streamlit UI, υβριδικό scraping (BeautifulSoup / __NEXT_DATA__ +
                  Playwright infinite scroll) και εξαγωγή σε CSV / Excel.
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => handleCopy(appPyCode, 'app-py')}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
                >
                  {copiedId === 'app-py' ? (
                    <Check className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                  {copiedId === 'app-py' ? 'Αντιγράφηκε' : 'Αντιγραφή Κώδικα'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadAppPy}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Λήψη app.py
                </button>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs font-mono text-slate-400">
                <span>app.py</span>
                <span>{appPyCode.split('\n').length} γραμμές</span>
              </div>
              <pre className="p-4 text-xs font-mono text-slate-100 overflow-x-auto max-h-[560px] overflow-y-auto leading-relaxed">
                <code>{appPyCode || 'Φόρτωση κώδικα...'}</code>
              </pre>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">requirements.txt</h2>
                <pre className="mt-2 text-xs font-mono text-slate-600 whitespace-pre-wrap">
                  {requirementsTxt}
                </pre>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleCopy(requirementsTxt, 'req-txt')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {copiedId === 'req-txt' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Αντιγραφή
                </button>
                <button
                  type="button"
                  onClick={handleDownloadRequirements}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Λήψη requirements.txt
                </button>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'setup' && (
          <div className="max-w-3xl space-y-6">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Οδηγίες Τοπικής Εκτέλεσης (Streamlit)
              </h1>
              <p className="mt-1.5 text-sm text-slate-600">
                Ακολουθήστε τα παρακάτω βήματα στον υπολογιστή σας (Python 3.9+) για να τρέξετε το
                πλήρες περιβάλλον με Playwright headless browser.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="text-sm font-semibold text-slate-900">
                    01. Δημιουργία εικονικού περιβάλλοντος &amp; εγκατάσταση βιβλιοθηκών
                  </h2>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'pip install streamlit pandas playwright beautifulsoup4 requests openpyxl',
                        'cmd-1',
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedId === 'cmd-1' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Αντιγραφή
                  </button>
                </div>
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-slate-900 text-slate-100 rounded-lg font-mono text-xs overflow-x-auto">
                  <Terminal className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    pip install streamlit pandas playwright beautifulsoup4 requests openpyxl
                  </span>
                </div>
              </div>

              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="text-sm font-semibold text-slate-900">
                    02. Εγκατάσταση Chromium browser για το Playwright
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopy('playwright install chromium', 'cmd-2')}
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedId === 'cmd-2' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Αντιγραφή
                  </button>
                </div>
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-slate-900 text-slate-100 rounded-lg font-mono text-xs overflow-x-auto">
                  <Terminal className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>playwright install chromium</span>
                </div>
              </div>

              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between gap-4">
                  <h2 className="text-sm font-semibold text-slate-900">
                    03. Εκκίνηση της εφαρμογής Streamlit
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopy('streamlit run app.py', 'cmd-3')}
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copiedId === 'cmd-3' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Αντιγραφή
                  </button>
                </div>
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-slate-900 text-slate-100 rounded-lg font-mono text-xs overflow-x-auto">
                  <Terminal className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>streamlit run app.py</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
