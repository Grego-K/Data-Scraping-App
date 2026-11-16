"""
Wolt Store Catalog Extractor (Streamlit + Playwright / BeautifulSoup)
--------------------------------------------------------------------
Εφαρμογή Python με γραφικό περιβάλλον Streamlit για αυτόματη εξαγωγή
κατηγοριών, ονομάτων προϊόντων και τιμών από οποιοδήποτε κατάστημα Wolt,
με δυνατότητα εξαγωγής σε αρχείο CSV και Excel (.xlsx).
"""

import io
import json
import re
import time
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlparse

import pandas as pd
import requests
import streamlit as st
from bs4 import BeautifulSoup

# ---------------------------------------------------------------------------
# Ρύθμιση σελίδας Streamlit
# ---------------------------------------------------------------------------
st.set_page_config(
    page_title="Wolt Catalog Extractor",
    page_icon="🛒",
    layout="wide",
)

# Προεπιλεγμένα HTTP Headers για αποφυγή απλών blocks κατά το fast-path request
DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "el-GR,el;q=0.9,en-US;q=0.8,en;q=0.7",
}


# ---------------------------------------------------------------------------
# Βοηθητικές συναρτήσεις καθαρισμού & μορφοποίησης δεδομένων
# ---------------------------------------------------------------------------
def extract_store_slug(url: str) -> Optional[str]:
    """Εξάγει το αναγνωριστικό (slug) του καταστήματος από το Wolt URL."""
    parsed = urlparse(url.strip())
    parts = [p for p in parsed.path.split("/") if p]
    if not parts:
        return None
    # Συνήθως η μορφή είναι /<lang>/<country>/<city>/restaurant/<slug> ή /venue/<slug>
    for marker in ("restaurant", "venue"):
        if marker in parts:
            idx = parts.index(marker)
            if idx + 1 < len(parts):
                return parts[idx + 1]
    return parts[-1]


def format_price_from_cents(cents: Optional[int], currency: str = "€") -> str:
    """Μετατρέπει τιμή από ακέραια λεπτά (π.χ. 850) σε μορφή '8,50 €'."""
    if cents is None:
        return ""
    try:
        value = float(cents) / 100.0
        return f"{value:,.2f} {currency}".replace(",", "X").replace(".", ",").replace("X", ".")
    except (ValueError, TypeError):
        return ""


def normalize_price_text(raw_price: str) -> str:
    """Καθαρίζει κείμενο τιμής που εξάγεται από το DOM."""
    if not raw_price:
        return ""
    cleaned = re.sub(r"\s+", " ", raw_price).strip()
    # Εντοπισμός μοτίβου τιμής όπως '8,50 €' ή '€8.50'
    match = re.search(r"(\d+[.,]\d{1,2}\s*€|€\s*\d+[.,]\d{1,2}|\d+\s*€)", cleaned)
    return match.group(1).strip() if match else cleaned


def deduplicate_rows(rows: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Αφαιρεί διπλότυπα προϊόντα διατηρώντας τη σειρά εμφάνισης."""
    seen: set[Tuple[str, str]] = set()
    unique: List[Dict[str, str]] = []
    for row in rows:
        category = row.get("Κατηγορία", "").strip() or "Χωρίς Κατηγορία"
        name = row.get("Όνομα Προϊόντος", "").strip()
        price = row.get("Τιμή", "").strip()
        if not name:
            continue
        key = (category.lower(), name.lower())
        if key not in seen:
            seen.add(key)
            unique.append(
                {
                    "Κατηγορία": category,
                    "Όνομα Προϊόντος": name,
                    "Τιμή": price,
                }
            )
    return unique


# ---------------------------------------------------------------------------
# JSON Parsers (για __NEXT_DATA__ και Wolt API JSON payloads)
# ---------------------------------------------------------------------------
def parse_wolt_json_payload(data: dict) -> List[Dict[str, str]]:
    """
    Αναλύει αναδρομικά δομές JSON της Wolt (από __NEXT_DATA__ ή XHR responses)
    για να εξάγει κατηγορίες, ονόματα προϊόντων και τιμές.
    """
    rows: List[Dict[str, str]] = []
    if not isinstance(data, dict):
        return rows

    # Περίπτωση Α: Δομή με 'categories' & 'items' (συχνή στο Wolt menu JSON)
    items_by_id: Dict[str, dict] = {}
    raw_items = data.get("items")
    if isinstance(raw_items, list):
        for item in raw_items:
            if isinstance(item, dict) and item.get("id"):
                items_by_id[str(item["id"])] = item

    raw_categories = data.get("categories")
    if isinstance(raw_categories, list) and raw_categories:
        for cat in raw_categories:
            if not isinstance(cat, dict):
                continue
            cat_name = cat.get("name") or cat.get("title") or "Χωρίς Κατηγορία"
            if isinstance(cat_name, list) and cat_name:
                cat_name = cat_name[0].get("value", "Χωρίς Κατηγορία")

            # Αν τα items είναι inline μέσα στην κατηγορία
            cat_items = cat.get("items") or cat.get("item_ids") or []
            for entry in cat_items:
                item_obj = entry if isinstance(entry, dict) else items_by_id.get(str(entry))
                if not isinstance(item_obj, dict):
                    continue
                item_name = item_obj.get("name") or item_obj.get("title") or ""
                if isinstance(item_name, list) and item_name:
                    item_name = item_name[0].get("value", "")
                price_cents = item_obj.get("baseprice")
                if price_cents is None:
                    price_cents = item_obj.get("price")
                price_str = (
                    format_price_from_cents(price_cents)
                    if isinstance(price_cents, (int, float))
                    else normalize_price_text(str(price_cents or ""))
                )
                if item_name:
                    rows.append(
                        {
                            "Κατηγορία": str(cat_name).strip(),
                            "Όνομα Προϊόντος": str(item_name).strip(),
                            "Τιμή": price_str,
                        }
                    )

    # Περίπτωση Β: Δομή sections -> items (π.χ. consumer-api assortment/dynamic)
    sections = data.get("sections")
    if isinstance(sections, list):
        for sec in sections:
            if not isinstance(sec, dict):
                continue
            sec_title = sec.get("title") or sec.get("name") or "Χωρίς Κατηγορία"
            sec_items = sec.get("items") or []
            if isinstance(sec_items, list):
                for item in sec_items:
                    if not isinstance(item, dict):
                        continue
                    # Μερικές φορές το προϊόν βρίσκεται μέσα σε nested 'item' key
                    inner = item.get("item") if isinstance(item.get("item"), dict) else item
                    item_name = inner.get("name") or inner.get("title") or item.get("title") or ""
                    price_cents = inner.get("baseprice") or inner.get("price")
                    formatted = inner.get("formatted_price") or item.get("formatted_price")
                    if formatted:
                        price_str = normalize_price_text(str(formatted))
                    elif isinstance(price_cents, (int, float)):
                        price_str = format_price_from_cents(price_cents)
                    else:
                        price_str = ""
                    if item_name:
                        rows.append(
                            {
                                "Κατηγορία": str(sec_title).strip(),
                                "Όνομα Προϊόντος": str(item_name).strip(),
                                "Τιμή": price_str,
                            }
                        )

    # Αν δεν βρήκαμε ακόμη προϊόντα, ψάχνουμε αναδρομικά σε nested dicts (π.χ. props.pageProps)
    if not rows:
        for val in data.values():
            if isinstance(val, dict):
                rows.extend(parse_wolt_json_payload(val))
            elif isinstance(val, list):
                for elem in val:
                    if isinstance(elem, dict):
                        rows.extend(parse_wolt_json_payload(elem))

    return deduplicate_rows(rows)


# ---------------------------------------------------------------------------
# Στρατηγική 1: Γρήγορο scraping μέσω Requests + BeautifulSoup (__NEXT_DATA__ / JSON)
# ---------------------------------------------------------------------------
def scrape_fast_json(url: str) -> List[Dict[str, str]]:
    """
    Προσπαθεί να εξάγει τα δεδομένα γρήγορα χωρίς browser:
    1) Από το <script id="__NEXT_DATA__"> ή άλλα JSON script tags της σελίδας.
    2) Από το public venue JSON endpoint της Wolt (αν είναι προσβάσιμο).
    """
    session = requests.Session()
    session.headers.update(DEFAULT_HEADERS)

    # 1. Έλεγχος HTML για __NEXT_DATA__ ή embedded JSON
    try:
        resp = session.get(url, timeout=15)
        if resp.status_code == 200 and resp.text:
            soup = BeautifulSoup(resp.text, "html.parser")
            next_data_tag = soup.find("script", id="__NEXT_DATA__")
            if next_data_tag and next_data_tag.string:
                payload = json.loads(next_data_tag.string)
                extracted = parse_wolt_json_payload(payload)
                if extracted:
                    return extracted

            # Έλεγχος και σε λοιπά application/json script tags
            for script in soup.find_all("script", attrs={"type": "application/json"}):
                if not script.string:
                    continue
                try:
                    payload = json.loads(script.string)
                    extracted = parse_wolt_json_payload(payload)
                    if extracted:
                        return extracted
                except json.JSONDecodeError:
                    continue
    except requests.RequestException:
        pass

    # 2. Προσπάθεια μέσω Wolt public venue API (εφόσον εντοπιστεί έγκυρο slug)
    slug = extract_store_slug(url)
    if slug:
        api_candidates = [
            f"https://consumer-api.wolt.com/order-xp/web/v1/pages/venue/slug/{slug}/dynamic/",
            f"https://restaurant-api.wolt.com/v4/venues/slug/{slug}/menu",
        ]
        for api_url in api_candidates:
            try:
                api_resp = session.get(
                    api_url,
                    headers={**DEFAULT_HEADERS, "Accept": "application/json"},
                    timeout=15,
                )
                if api_resp.status_code == 200:
                    payload = api_resp.json()
                    extracted = parse_wolt_json_payload(payload)
                    if extracted:
                        return extracted
            except (requests.RequestException, ValueError):
                continue

    return []


# ---------------------------------------------------------------------------
# Στρατηγική 2: Playwright με Network Interception & Infinite Scroll
# ---------------------------------------------------------------------------
def scrape_with_playwright(url: str, max_scroll_steps: int = 80) -> List[Dict[str, str]]:
    """
    Εκκινεί headless Chromium μέσω Playwright:
    - Υποκλέπτει τυχόν XHR/Fetch JSON responses του μενού της Wolt.
    - Εκτελεί σταδιακό scroll (infinite / virtualized scroll) από την κορυφή ως
      το τέλος της σελίδας και συλλέγει τα προϊόντα ανά κατηγορία από το DOM.
    """
    from playwright.sync_api import sync_playwright

    captured_json_rows: List[Dict[str, str]] = []
    dom_rows: List[Dict[str, str]] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            user_agent=DEFAULT_HEADERS["User-Agent"],
            locale="el-GR",
            viewport={"width": 1440, "height": 900},
        )
        page = context.new_page()

        # Callback για αυτόματη καταγραφή JSON απαντήσεων από APIs της Wolt
        def handle_response(response):
            try:
                res_url = response.url
                if (
                    response.status == 200
                    and "wolt.com" in res_url
                    and any(k in res_url for k in ("menu", "assortment", "venue", "items"))
                    and "application/json" in response.headers.get("content-type", "")
                ):
                    data = response.json()
                    parsed = parse_wolt_json_payload(data)
                    if parsed:
                        captured_json_rows.extend(parsed)
            except Exception:
                pass

        page.on("response", handle_response)

        # Φόρτωση της σελίδας του καταστήματος
        page.goto(url, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(3000)

        # Αποδοχή banner cookies αν εμφανιστεί ώστε να μην εμποδίζει το scroll
        cookie_selectors = [
            'button[data-test-id="allow-all-cookies"]',
            'button:has-text("Αποδοχή όλων")',
            'button:has-text("Αποδοχή")',
            'button:has-text("Accept all")',
            'button:has-text("Allow all")',
        ]
        for selector in cookie_selectors:
            try:
                btn = page.locator(selector).first
                if btn.is_visible(timeout=1500):
                    btn.click()
                    page.wait_for_timeout(800)
                    break
            except Exception:
                continue

        # Εξαγωγή ορατών κατηγοριών & προϊόντων σε κάθε βήμα scroll
        # (καλύπτει τόσο infinite scroll όσο και virtualized lists)
        extract_visible_js = """
        () => {
            const results = [];
            // Αναζήτηση sections κατηγοριών στη Wolt
            const categorySections = document.querySelectorAll(
                '[data-test-id="MenuCategory"], section[data-category-id], div[data-test-id*="category"]'
            );

            if (categorySections.length > 0) {
                categorySections.forEach((section) => {
                    const headingEl = section.querySelector('h2, h3, [data-test-id="MenuCategoryHeading"]');
                    const category = headingEl ? headingEl.innerText.trim() : 'Χωρίς Κατηγορία';

                    const cards = section.querySelectorAll(
                        '[data-test-id="horizontal-item-card"], [data-test-id="vertical-item-card"], [data-test-id*="item-card"], button[data-test-id*="Item"]'
                    );

                    cards.forEach((card) => {
                        const titleEl = card.querySelector(
                            '[data-test-id="horizontal-item-card-header"], [data-test-id="vertical-item-card-header"], h3, h4, p'
                        );
                        const priceEl = card.querySelector(
                            '[data-test-id="horizontal-item-card-price"], [data-test-id="vertical-item-card-price"], span[data-test-id*="price"]'
                        );

                        const name = titleEl ? titleEl.innerText.trim() : '';
                        let price = priceEl ? priceEl.innerText.trim() : '';

                        if (!price) {
                            const textMatch = card.innerText.match(/(\\d+[.,]\\d{1,2}\\s*€|€\\s*\\d+[.,]\\d{1,2})/);
                            price = textMatch ? textMatch[1] : '';
                        }

                        if (name) {
                            results.push({ category, name, price });
                        }
                    });
                });
            } else {
                // Εναλλακτική σάρωση βάσει DOM order (h2/h3 headings + κάρτες προϊόντων)
                let currentCategory = 'Γενικός Κατάλογος';
                const nodes = document.querySelectorAll('h2, h3, [data-test-id*="item-card"]');
                nodes.forEach((node) => {
                    if (node.tagName === 'H2' || node.tagName === 'H3') {
                        const txt = node.innerText.trim();
                        if (txt && txt.length < 80) currentCategory = txt;
                    } else {
                        const titleEl = node.querySelector('h3, h4, p, [data-test-id*="header"]');
                        const priceEl = node.querySelector('[data-test-id*="price"]');
                        const name = titleEl ? titleEl.innerText.trim() : '';
                        let price = priceEl ? priceEl.innerText.trim() : '';
                        if (!price) {
                            const m = node.innerText.match(/(\\d+[.,]\\d{1,2}\\s*€|€\\s*\\d+[.,]\\d{1,2})/);
                            price = m ? m[1] : '';
                        }
                        if (name) {
                            results.push({ category: currentCategory, name, price });
                        }
                    }
                });
            }
            return results;
        }
        """

        last_scroll_y = -1
        stagnant_steps = 0

        for _ in range(max_scroll_steps):
            # Συλλογή δεδομένων στο τρέχον viewport
            try:
                batch = page.evaluate(extract_visible_js)
                for item in batch:
                    dom_rows.append(
                        {
                            "Κατηγορία": item.get("category", "Χωρίς Κατηγορία"),
                            "Όνομα Προϊόντος": item.get("name", ""),
                            "Τιμή": normalize_price_text(item.get("price", "")),
                        }
                    )
            except Exception:
                pass

            # Ομαλό scroll προς τα κάτω κατά ~75% του ύψους παραθύρου
            scroll_state = page.evaluate(
                """
                () => {
                    window.scrollBy(0, Math.floor(window.innerHeight * 0.75));
                    return {
                        y: window.scrollY,
                        maxScroll: document.documentElement.scrollHeight - window.innerHeight
                    };
                }
                """
            )
            page.wait_for_timeout(650)

            current_y = scroll_state.get("y", 0)
            max_scroll = scroll_state.get("maxScroll", 0)

            if current_y == last_scroll_y or current_y >= max_scroll:
                stagnant_steps += 1
                if stagnant_steps >= 3:
                    break
            else:
                stagnant_steps = 0
            last_scroll_y = current_y

        browser.close()

    # Προτίμηση στα JSON responses (πιο καθαρά και πλήρη) αν βρέθηκαν, αλλιώς DOM
    if captured_json_rows:
        return deduplicate_rows(captured_json_rows)
    return deduplicate_rows(dom_rows)


# ---------------------------------------------------------------------------
# Ενοποιημένη συνάρτηση εξαγωγής & δημιουργίας Excel / CSV
# ---------------------------------------------------------------------------
def extract_wolt_catalog(url: str) -> Tuple[pd.DataFrame, str]:
    """
    Εκτελεί τη διαδικασία εξαγωγής με fallback:
    Πρώτα fast JSON/BeautifulSoup και αν χρειαστεί Playwright.
    Επιστρέφει (DataFrame, μέθοδος_που_χρησιμοποιήθηκε).
    """
    rows = scrape_fast_json(url)
    method_used = "Fast JSON / BeautifulSoup"

    if not rows:
        rows = scrape_with_playwright(url)
        method_used = "Playwright (Dynamic Scroll & DOM/API)"

    df = pd.DataFrame(rows, columns=["Κατηγορία", "Όνομα Προϊόντος", "Τιμή"])
    return df, method_used


def dataframe_to_excel_bytes(df: pd.DataFrame) -> bytes:
    """Μετατρέπει το DataFrame σε αρχείο Excel (.xlsx) στη μνήμη."""
    output = io.BytesIO()
    with pd.ExcelWriter(output, engine="openpyxl") as writer:
        df.to_excel(writer, index=False, sheet_name="Κατάλογος Wolt")
        worksheet = writer.sheets["Κατάλογος Wolt"]
        # Αυτόματη προσαρμογή πλάτους στηλών για ευανάγνωστο Excel
        for col_idx, col_name in enumerate(df.columns, start=1):
            max_len = max(
                [len(str(col_name))] + [len(str(v)) for v in df[col_name].tolist()]
            )
            col_letter = worksheet.cell(row=1, column=col_idx).column_letter
            worksheet.column_dimensions[col_letter].width = min(max_len + 4, 60)
    return output.getvalue()


# ---------------------------------------------------------------------------
# Γραφικό Περιβάλλον Χρήστη (Streamlit UI)
# ---------------------------------------------------------------------------
def main() -> None:
    st.title("🛒 Εξαγωγή Καταλόγου Καταστήματος Wolt")
    st.markdown(
        "Εισάγετε το URL ενός καταστήματος από τη **Wolt** για να εξάγετε αυτόματα "
        "όλες τις κατηγορίες, τα προϊόντα και τις τιμές τους σε **CSV** ή **Excel (.xlsx)**."
    )

    # Κρατάμε τα αποτελέσματα στο session_state ώστε να μην χάνονται κατά το download
    if "catalog_df" not in st.session_state:
        st.session_state.catalog_df = None
    if "extract_method" not in st.session_state:
        st.session_state.extract_method = ""

    # Πεδίο εισαγωγής URL καταστήματος Wolt
    wolt_url = st.text_input(
        "Wolt Store URL",
        placeholder="π.χ. https://wolt.com/el/grc/athens/restaurant/...",
        help="Επικολλήστε τον πλήρη σύνδεσμο του καταστήματος από το wolt.com",
    )

    extract_clicked = st.button("Εξαγωγή Καταλόγου", type="primary")

    if extract_clicked:
        cleaned_url = wolt_url.strip()
        if not cleaned_url or "wolt.com" not in cleaned_url:
            st.error("Παρακαλώ εισάγετε ένα έγκυρο URL καταστήματος από το wolt.com.")
        else:
            with st.spinner("Γίνεται σάρωση και εξαγωγή του καταλόγου... Παρακαλώ περιμένετε."):
                try:
                    start_time = time.time()
                    df, method_used = extract_wolt_catalog(cleaned_url)
                    elapsed = time.time() - start_time

                    if df.empty:
                        st.warning(
                            "Δεν βρέθηκαν προϊόντα. Βεβαιωθείτε ότι το URL οδηγεί "
                            "σε ενεργή σελίδα καταστήματος της Wolt."
                        )
                    else:
                        st.session_state.catalog_df = df
                        st.session_state.extract_method = method_used
                        st.success(
                            f"Ολοκληρώθηκε! Εξήχθησαν **{len(df)}** προϊόντα σε "
                            f"**{df['Κατηγορία'].nunique()}** κατηγορίες "
                            f"({elapsed:.1f}s · Μέθοδος: {method_used})."
                        )
                except Exception as exc:
                    st.error(f"Παρουσιάστηκε σφάλμα κατά το scraping: {exc}")

    # Εμφάνιση πίνακα αποτελεσμάτων & κουμπιών λήψης
    df_result: Optional[pd.DataFrame] = st.session_state.catalog_df
    if df_result is not None and not df_result.empty:
        st.subheader("Προεπισκόπηση Καταλόγου")

        # Προαιρετικό φίλτρο κατηγορίας για γρήγορο έλεγχο στο UI
        categories = ["Όλες οι κατηγορίες"] + sorted(
            df_result["Κατηγορία"].dropna().unique().tolist()
        )
        selected_cat = st.selectbox("Φιλτράρισμα ανά κατηγορία:", categories)

        display_df = (
            df_result
            if selected_cat == "Όλες οι κατηγορίες"
            else df_result[df_result["Κατηγορία"] == selected_cat]
        )

        st.dataframe(display_df, use_container_width=True, hide_index=True)

        # Προετοιμασία αρχείων CSV (utf-8-sig για σωστή εμφάνιση ελληνικών στο Excel) & XLSX
        csv_bytes = df_result.to_csv(index=False).encode("utf-8-sig")
        excel_bytes = dataframe_to_excel_bytes(df_result)

        col1, col2, _ = st.columns([1, 1, 3])
        with col1:
            st.download_button(
                label="⬇️ Λήψη σε CSV",
                data=csv_bytes,
                file_name="wolt_catalog.csv",
                mime="text/csv",
                use_container_width=True,
            )
        with col2:
            st.download_button(
                label="⬇️ Λήψη σε Excel (.xlsx)",
                data=excel_bytes,
                file_name="wolt_catalog.xlsx",
                mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                use_container_width=True,
            )


if __name__ == "__main__":
    main()
