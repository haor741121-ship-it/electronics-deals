#!/usr/bin/env python3
"""
Cloud deal fetcher for GitHub Actions (runs 3x daily at 07:35, 11:35 & 19:35 Asia/Taipei).
Features:
- Accent & symbol normalization (e.g., vívoactive -> vivoactive)
- Trust level & safety badges (官方直營 / 7天鑑賞期 / PTT 有發票・保固內・可面交・地區)
- Anti-scam & accessory filtering + abnormally low price caution alert
- Historical lowest price tracking (data/history.json) & price drop detection
- Optional Discord / Telegram push notifications for under-budget or all-time-low deals
Uses only Python 3 standard library (zero pip dependencies).
"""

import json
import os
import re
import html
import statistics
import unicodedata
import urllib.request
import urllib.parse
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WATCHLIST_PATH = ROOT / "data" / "watchlist.json"
DEALS_PATH = ROOT / "data" / "deals.json"
HISTORY_PATH = ROOT / "data" / "history.json"
PLATFORMS_PATH = ROOT / "data" / "platforms.json"

TW_TZ = timezone(timedelta(hours=8))
NOW_ISO = datetime.now(TW_TZ).isoformat(timespec="seconds")

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
}

EXCLUDE_PATTERN = re.compile(
    r"保護殼|保護套|耳罩|海綿|替換|收納盒|收納包|貼膜|保護貼|玻璃貼|充電線|傳輸線|轉接頭|支架|鍵盤膜|防塵塞|貼紙|袋子|錶帶|表帶|充電座|空盒|故障|零件機|殺肉|訂金|定金|租借|出租|代購費"
)

CITY_PATTERN = re.compile(r"(雙北|台北|臺北|新北|桃園|新竹|苗栗|台中|臺中|彰化|南投|雲林|嘉義|台南|臺南|高雄|屏東|宜蘭|花蓮|台東|臺東)")


def normalize_query(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    cleaned = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    cleaned = re.sub(r"[™®©()\[\]{}]", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def fetch_text(url: str, timeout: int = 12, extra_headers: dict | None = None) -> str:
    hdrs = dict(HEADERS)
    if extra_headers:
        hdrs.update(extra_headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def get_min_reasonable_price(model: dict) -> int:
    if model.get("min_price_twd"):
        return int(model["min_price_twd"])
    target = model.get("target_price_twd")
    return int(target * 0.25) if target else 300


def get_exclude_keywords(model: dict) -> list[str]:
    raw = model.get("exclude_keywords") or []
    if isinstance(raw, str):
        raw = re.split(r"[,，、\s]+", raw)
    return [k.strip().lower() for k in raw if k and k.strip()]


def matches_model_exclude(title: str, model: dict) -> bool:
    low = title.lower()
    for kw in get_exclude_keywords(model):
        if kw in low:
            return True
    return False


CORE_TIER_WORDS = {"pro", "ultra", "super", "ti", "max", "mini", "plus", "air", "oled", "lite", "se", "nfc"}


def matches_model_core_tokens(title: str, model: dict) -> bool:
    """Require key version numbers and tier words (e.g. 9, 6, pro, ultra) from model name to appear in title."""
    norm_model = normalize_query(model["name"]).lower()
    norm_title = normalize_query(title).lower()

    # Check numeric version tokens (e.g. "9", "6", "4070")
    nums = set(re.findall(r"(?<![a-z0-9])\d+(?![a-z0-9])", norm_model))
    for n in nums:
        # Ignore standalone single-digit screen sizes like "7" only if model has other specific numbers? Keep strict for version accuracy
        if not re.search(rf"(?<!\d){re.escape(n)}(?!\d)", norm_title):
            return False

    # Check key tier words (pro, ultra, super, ti, max, etc.)
    words = set(re.findall(r"[a-z]+", norm_model))
    for tw in words & CORE_TIER_WORDS:
        if tw not in norm_title:
            return False

    return True


BRAND_ALIASES = [
    ("xiaomi", "小米"),
    ("redmi", "紅米"),
    ("boox", "文石"),
    ("sony", "索尼"),
    ("apple", "蘋果"),
    ("samsung", "三星"),
    ("asus", "華碩"),
    ("acer", "宏碁"),
    ("lenovo", "聯想"),
    ("nintendo", "任天堂"),
    ("logitech", "羅技"),
    ("dyson", "戴森"),
]


def build_query_variants(query: str) -> list[str]:
    variants = [query]
    low = query.lower()
    for en, zh in BRAND_ALIASES:
        if en in low and zh not in query:
            alt = re.sub(re.escape(en), zh, query, flags=re.I).strip()
            if alt not in variants:
                variants.append(alt)
        elif zh in query and en not in low:
            alt = query.replace(zh, en).strip()
            if alt not in variants:
                variants.append(alt)
    return variants[:3]


def fetch_pchome(model: dict, stats: dict) -> tuple[list[dict], int | None]:
    deals = []
    official_price = None
    base_query = normalize_query(model["name"])
    min_price = get_min_reasonable_price(model)
    max_price = model.get("target_price_twd")
    seen_ids = set()

    for query in build_query_variants(base_query):
        if len(deals) >= 6 and official_price is not None:
            break
        encoded = urllib.parse.quote(query)
        url = f"https://ecshweb.pchome.com.tw/search/v3.3/all/results?q={encoded}&page=1&sort=prc/ac"

        try:
            data = json.loads(fetch_text(url))
            stats["PChome 24h"]["ok"] = True
            prods = data.get("prods") or []
            for p in prods:
                pid = p.get("Id")
                if not pid or pid in seen_ids:
                    continue
                price = int(p.get("price") or 0)
                title = (p.get("name") or "").strip()
                if price < min_price or not title:
                    continue
                if EXCLUDE_PATTERN.search(title) or matches_model_exclude(title, model) or not matches_model_core_tokens(title, model):
                    continue
                cond = "refurbished" if re.search(r"福利品|拆封|二手|展示|整新", title) else "new"
                # Record lowest brand-new official retail price BEFORE max_price filtering
                if cond == "new" and official_price is None:
                    official_price = price

                if len(deals) >= 6:
                    continue
                if max_price is not None and price > int(max_price):
                    continue
                if model.get("condition") == "new" and cond != "new":
                    continue
                if model.get("condition") == "used" and cond == "new":
                    continue

                orig = p.get("originPrice")
                orig_price = int(orig) if orig and int(orig) > price else None

                trust_badges = ["大型直營", "7天鑑賞期"]
                if re.search(r"公司貨|原廠|保固", title):
                    trust_badges.append("原廠保固")
                if cond == "refurbished":
                    trust_badges.append("官方福利品")

                seen_ids.add(pid)
                deals.append({
                    "id": f"pchome-{pid}",
                    "model_id": model["id"],
                    "model_name": model["name"],
                    "title": title,
                    "price_twd": price,
                    "original_price": orig_price,
                    "currency_note": "NT$",
                    "platform": "PChome 24h",
                    "market": "tw_ecom",
                    "condition": cond,
                    "trust_level": "high",
                    "trust_badges": trust_badges,
                    "location": None,
                    "posted_at": None,
                    "url": f"https://24h.pchome.com.tw/prod/{pid}",
                    "found_at": NOW_ISO,
                })
        except Exception as e:
            stats["PChome 24h"]["errors"] += 1
            print(f"[WARN] PChome failed for {query}: {e}")
    stats["PChome 24h"]["found"] += len(deals)
    return deals, official_price


def fetch_yahoo_shopping(model: dict, stats: dict) -> tuple[list[dict], int | None]:
    """Fetch public search listings from Yahoo Shopping Taiwan (graceful fallback if blocked)."""
    deals = []
    official_price = None
    base_query = normalize_query(model["name"])
    min_price = get_min_reasonable_price(model)
    max_price = model.get("target_price_twd")
    seen_urls = set()

    for query in build_query_variants(base_query):
        if len(deals) >= 5 and official_price is not None:
            break
        encoded = urllib.parse.quote(query)
        url = f"https://tw.buy.yahoo.com/search/product?p={encoded}&sort=price_asc"
        try:
            body = fetch_text(url, timeout=10)
            stats["Yahoo 購物中心"]["ok"] = True
            # Yahoo embeds product objects with ec_title / ec_price / ec_productid or JSON-LD ItemList
            items = re.findall(
                r'"ec_productid"\s*:\s*"(\d+)".*?"ec_title"\s*:\s*"([^"]+)".*?"ec_price"\s*:\s*(\d+)',
                body,
            )
            if not items:
                items = re.findall(
                    r'"ec_title"\s*:\s*"([^"]+)".*?"ec_price"\s*:\s*(\d+).*?"ec_productid"\s*:\s*"(\d+)"',
                    body,
                )
                items = [(pid, t, pr) for (t, pr, pid) in items]

            for pid, raw_title, raw_price in items:
                prod_url = f"https://tw.buy.yahoo.com/gdsale/gdsale.asp?gdid={pid}"
                if prod_url in seen_urls:
                    continue
                try:
                    title = json.loads(f'"{raw_title}"').strip()
                except Exception:
                    title = raw_title.strip()
                price = int(raw_price)
                if price < min_price or not title:
                    continue
                if EXCLUDE_PATTERN.search(title) or matches_model_exclude(title, model) or not matches_model_core_tokens(title, model):
                    continue
                cond = "refurbished" if re.search(r"福利品|拆封|二手|展示|整新", title) else "new"
                if cond == "new" and official_price is None:
                    official_price = price
                if len(deals) >= 5:
                    continue
                if max_price is not None and price > int(max_price):
                    continue
                if model.get("condition") == "new" and cond != "new":
                    continue
                if model.get("condition") == "used" and cond == "new":
                    continue

                seen_urls.add(prod_url)
                deals.append({
                    "id": f"yahoo-{pid}",
                    "model_id": model["id"],
                    "model_name": model["name"],
                    "title": title,
                    "price_twd": price,
                    "original_price": None,
                    "currency_note": "NT$",
                    "platform": "Yahoo 購物中心",
                    "market": "tw_ecom",
                    "condition": cond,
                    "trust_level": "high",
                    "trust_badges": ["大型直營", "7天鑑賞期"],
                    "location": None,
                    "posted_at": None,
                    "url": prod_url,
                    "found_at": NOW_ISO,
                })
        except Exception as e:
            stats["Yahoo 購物中心"]["errors"] += 1
            print(f"[WARN] Yahoo Shopping failed for {query}: {e}")
    stats["Yahoo 購物中心"]["found"] += len(deals)
    return deals, official_price


def fetch_ruten(model: dict, stats: dict) -> list[dict]:
    """Fetch public search listings from Ruten Taiwan (graceful fallback if blocked)."""
    deals = []
    base_query = normalize_query(model["name"])
    min_price = get_min_reasonable_price(model)
    max_price = model.get("target_price_twd")
    seen_ids = set()

    for query in build_query_variants(base_query):
        if len(deals) >= 5:
            break
        encoded = urllib.parse.quote(query)
        search_url = f"https://rtapi.ruten.com.tw/api/search/v3/index.php/core/prod?type=direct&sort=prc%2Fac&offset=1&limit=20&q={encoded}"
        try:
            s_data = json.loads(fetch_text(search_url, timeout=10, extra_headers={"Referer": "https://www.ruten.com.tw/"}))
            stats["露天拍賣"]["ok"] = True
            rows = s_data.get("Rows") or []
            ids = [str(r.get("Id")) for r in rows if r.get("Id") and str(r.get("Id")) not in seen_ids][:15]
            if not ids:
                continue
            detail_url = f"https://rtapi.ruten.com.tw/api/prod/v2/index.php/prod?id={','.join(ids)}"
            prods = json.loads(fetch_text(detail_url, timeout=10, extra_headers={"Referer": "https://www.ruten.com.tw/"}))
            if not isinstance(prods, list):
                continue
            for p in prods:
                if len(deals) >= 5:
                    break
                pid = str(p.get("Id") or "")
                title = (p.get("Name") or "").strip()
                pr_range = p.get("PriceRange") or []
                if not pid or not title or not pr_range:
                    continue
                price = int(pr_range[0])
                if price < min_price:
                    continue
                if max_price is not None and price > int(max_price):
                    continue
                if EXCLUDE_PATTERN.search(title) or matches_model_exclude(title, model) or not matches_model_core_tokens(title, model):
                    continue
                is_used = bool(re.search(r"二手|福利品|拆封|展示|9成新|九成新|近全新", title))
                cond = "used" if is_used else "new"
                if model.get("condition") == "new" and cond != "new":
                    continue
                if model.get("condition") == "used" and cond == "new":
                    continue

                seen_ids.add(pid)
                deals.append({
                    "id": f"ruten-{pid}",
                    "model_id": model["id"],
                    "model_name": model["name"],
                    "title": title,
                    "price_twd": price,
                    "original_price": None,
                    "currency_note": "NT$",
                    "platform": "露天拍賣",
                    "market": "secondhand" if is_used else "tw_ecom",
                    "condition": cond,
                    "trust_level": "medium",
                    "trust_badges": ["露天賣家"],
                    "location": None,
                    "posted_at": None,
                    "url": f"https://www.ruten.com.tw/item/show?{pid}",
                    "found_at": NOW_ISO,
                })
        except Exception as e:
            stats["露天拍賣"]["errors"] += 1
            print(f"[WARN] Ruten failed for {query}: {e}")
    stats["露天拍賣"]["found"] += len(deals)
    return deals


def extract_ptt_price(text: str) -> int | None:
    patterns = [
        r"(?:欲售金額|售價|價格|欲售價格|賣價)[^\d]{0,8}(?:NT\$|NTD|\$)?\s*(\d{1,3}(?:,\d{3})+|\d{3,6})",
        r"(?:NT\$|NTD|\$)\s*(\d{1,3}(?:,\d{3})+|\d{3,6})",
        r"(\d{1,2}(?:\.\d)?)\s*[kK]",
    ]
    for idx, pat in enumerate(patterns):
        m = re.search(pat, text, re.I)
        if m:
            raw = m.group(1).replace(",", "")
            val = int(float(raw) * 1000) if idx == 2 else int(raw)
            if 300 <= val <= 300000:
                return val
    return None


def parse_ptt_url_datetime(post_url: str) -> datetime | None:
    m = re.search(r"/M\.(\d{9,11})\.A\.", post_url)
    if m:
        try:
            return datetime.fromtimestamp(int(m.group(1)), tz=TW_TZ)
        except Exception:
            return None
    return None


def parse_ptt_post_details(post_url: str, fallback_title: str) -> tuple[int | None, list[str], str | None, str | None, bool]:
    badges = []
    location = None
    posted_at = None
    is_expired = False
    price = extract_ptt_price(fallback_title)

    # 1. Exact timestamp directly from PTT URL (100% reliable)
    url_dt = parse_ptt_url_datetime(post_url)
    if url_dt is not None:
        age_days = (datetime.now(TW_TZ) - url_dt).days
        if age_days > 30:
            return None, [], None, url_dt.strftime("%Y/%m/%d"), True
        posted_at = url_dt.strftime("%m/%d")

    try:
        body_html = fetch_text(post_url, timeout=8, extra_headers={"Cookie": "over18=1"})
        # Fallback timestamp from HTML if URL didn't match
        if url_dt is None:
            time_m = re.search(r'article-meta-tag">時間</span>\s*<span class="article-meta-value">([^<]+)</span>', body_html)
            if time_m:
                raw_time = re.sub(r"\s+", " ", time_m.group(1).strip())
                try:
                    post_dt = datetime.strptime(raw_time, "%a %b %d %H:%M:%S %Y").replace(tzinfo=TW_TZ)
                    if (datetime.now(TW_TZ) - post_dt).days > 30:
                        return None, [], None, post_dt.strftime("%Y/%m/%d"), True
                    posted_at = post_dt.strftime("%m/%d")
                except Exception:
                    pass

        # Strip HTML tags for text inspection
        plain = re.sub(r"<[^>]+>", " ", body_html)
        plain = html.unescape(re.sub(r"\s+", " ", plain))
        # Focus on main content before comments ("※ 發信站")
        main_text = plain.split("※ 發信站")[0][:2500]

        if price is None:
            price = extract_ptt_price(main_text)

        if re.search(r"發票|購證|購買證明|電子發票", main_text):
            badges.append("有發票")
        if re.search(r"保固內|保固至|原廠保|台灣保|保固到|尚未過保", main_text) and not re.search(r"過保|無保", main_text):
            badges.append("保固內")
        if re.search(r"面交", main_text):
            badges.append("可面交")
        if re.search(r"全新未拆|未拆封", main_text):
            badges.append("全新未拆")
        if re.search(r"盒裝完整|原盒|配件齊全", main_text):
            badges.append("盒裝完整")

        loc_match = CITY_PATTERN.search(fallback_title) or CITY_PATTERN.search(main_text)
        if loc_match:
            location = loc_match.group(1).replace("臺", "台")
    except Exception:
        pass

    return price, badges, location, posted_at, is_expired


def fetch_ptt_secondhand(model: dict, stats: dict) -> list[dict]:
    deals = []
    if model.get("condition") == "new":
        return deals

    query = normalize_query(model["name"])
    min_price = get_min_reasonable_price(model)
    max_price = model.get("target_price_twd")
    cat = model.get("category", "")
    boards = ["HardwareSale", "MacShop", "mobilesales", "Headphone", "DC_SALE", "Gamesale"]
    if "顯示卡" in cat or "PC" in cat:
        boards = ["HardwareSale", "nb-shopping"]
    elif "筆電" in cat or "平板" in cat:
        boards = ["MacShop", "nb-shopping", "HardwareSale"]
    elif "耳機" in cat or "音訊" in cat:
        boards = ["Headphone", "HardwareSale"]
    elif "手機" in cat or "穿戴" in cat:
        boards = ["mobilesales", "watch", "MacShop", "HardwareSale"]
    elif "相機" in cat:
        boards = ["DC_SALE"]
    elif "遊戲" in cat:
        boards = ["Gamesale", "HardwareSale"]

    encoded = urllib.parse.quote(query)
    link_re = re.compile(r'<a href="(/bbs/[^"]+\.html)">([^<]+)</a>')

    picked = 0
    for board in boards:
        if picked >= 5:
            break
        search_url = f"https://www.ptt.cc/bbs/{board}/search?q={encoded}"
        try:
            body = fetch_text(search_url, extra_headers={"Cookie": "over18=1"})
            stats["PTT 二手"]["ok"] = True
            for href, raw_title in link_re.findall(body):
                if picked >= 5:
                    break
                title = html.unescape(raw_title).strip()
                if not re.search(r"\[賣|\[出售|\[販售", title):
                    continue
                if re.search(r"售出|已售|徵", title) or EXCLUDE_PATTERN.search(title) or matches_model_exclude(title, model) or not matches_model_core_tokens(title, model):
                    continue

                post_url = f"https://www.ptt.cc{href}"
                price, trust_badges, location, posted_at, is_expired = parse_ptt_post_details(post_url, title)
                if is_expired:
                    continue
                if price is not None and price < min_price:
                    continue
                if price is not None and max_price is not None and price > int(max_price):
                    continue

                deals.append({
                    "id": f"ptt-{board}-{abs(hash(href)) % 10000000}",
                    "model_id": model["id"],
                    "model_name": model["name"],
                    "title": title,
                    "price_twd": price,
                    "original_price": None,
                    "currency_note": "PTT 賣文（點擊看詳情）" if price is None else "PTT 二手",
                    "platform": f"PTT {board}",
                    "market": "secondhand",
                    "condition": "used",
                    "trust_level": "medium",
                    "trust_badges": trust_badges,
                    "location": location,
                    "posted_at": posted_at,
                    "url": post_url,
                    "found_at": NOW_ISO,
                })
                picked += 1
        except Exception as e:
            stats["PTT 二手"]["errors"] += 1
            print(f"[WARN] PTT {board} failed for {query}: {e}")
    stats["PTT 二手"]["found"] += len(deals)
    return deals


def load_platforms() -> list[dict]:
    if PLATFORMS_PATH.exists():
        try:
            data = json.loads(PLATFORMS_PATH.read_text(encoding="utf-8"))
            return data.get("platforms") or []
        except Exception as e:
            print(f"[WARN] Failed to load platforms.json: {e}")
    return []


def build_direct_lowprice_cards(model: dict, platforms: list[dict]) -> list[dict]:
    cards = []
    q = urllib.parse.quote(normalize_query(model["name"]))
    markets = model.get("markets") or ["tw_ecom", "secondhand", "overseas"]
    model_cond = model.get("condition", "any")

    for plat in platforms:
        if plat.get("enabled") is False:
            continue
        p_market = plat.get("market", "tw_ecom")
        if p_market not in markets:
            continue
        p_cond = plat.get("condition", "new")
        if model_cond == "new" and p_cond == "used":
            continue
        if model_cond == "used" and p_cond == "new" and p_market != "secondhand":
            continue

        tpl = (plat.get("url_template") or "").strip()
        if not tpl:
            continue
        if "{q}" not in tpl:
            low_tpl = tpl.lower()
            if "shopee.tw" in low_tpl:
                tpl = "https://shopee.tw/search?keyword={q}&order=asc&sortBy=price"
            elif "carousell.com" in low_tpl:
                tpl = "https://tw.carousell.com/search/{q}"
            elif "ruten.com.tw" in low_tpl:
                tpl = "https://www.ruten.com.tw/find/?q={q}&sort=prc%2Fac"
            elif "momoshop.com.tw" in low_tpl:
                tpl = "https://www.momoshop.com.tw/search/searchShop.jsp?keyword={q}&searchType=2"
            elif "books.com.tw" in low_tpl:
                tpl = "https://search.books.com.tw/search/query/key/{q}/sort/5"
            elif "buy.yahoo.com" in low_tpl:
                tpl = "https://tw.buy.yahoo.com/search/product?p={q}&sort=price_asc"
            elif "rakuten.com.tw" in low_tpl:
                tpl = "https://www.rakuten.com.tw/search/{q}/?s=2"
            elif "biggo.com.tw" in low_tpl:
                tpl = "https://biggo.com.tw/s/{q}/?sort=lp"
            elif "taobao.com" in low_tpl:
                tpl = "https://s.taobao.com/search?q={q}&sort=price-asc"
        url = tpl.replace("{q}", q) if "{q}" in tpl else tpl

        cards.append({
            "id": f"link-{plat.get('id', 'custom')}-{model['id']}",
            "model_id": model["id"],
            "model_name": model["name"],
            "title": f"{model['name']} — {plat.get('name', '自訂電商')} 低價搜尋",
            "price_twd": None,
            "original_price": None,
            "currency_note": plat.get("currency_note") or "低價直連",
            "platform": plat.get("name", "自訂電商"),
            "market": p_market,
            "condition": "used" if p_cond == "used" else "new",
            "trust_level": plat.get("trust_level", "medium"),
            "trust_badges": plat.get("trust_badges") or [],
            "location": None,
            "url": url,
            "found_at": NOW_ISO,
        })
    return cards


def flag_anomalies_and_update_history(models: list[dict], deals: list[dict], official_prices: dict) -> tuple[dict, list[dict]]:
    history = {"models": {}, "notified": {}}
    if HISTORY_PATH.exists():
        try:
            history = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
            history.setdefault("models", {})
            history.setdefault("notified", {})
        except Exception:
            history = {"models": {}, "notified": {}}

    prev_notified = history.get("notified") or {}
    new_notified = {}
    alerts = []

    for m in models:
        mid = m["id"]
        entry = history["models"].get(mid) or {
            "name": m["name"],
            "official_price_twd": None,
            "all_time_low_twd": None,
            "all_time_low_at": None,
            "previous_low_twd": None,
            "last_low_twd": None,
            "snapshots": [],
        }
        entry["name"] = m["name"]
        if official_prices.get(mid):
            entry["official_price_twd"] = official_prices[mid]
        history["models"][mid] = entry

        m_deals = [d for d in deals if d["model_id"] == mid and d.get("price_twd") is not None]
        if not m_deals:
            continue

        prices = [d["price_twd"] for d in m_deals]
        ref_price = m.get("target_price_twd") or (statistics.median(prices) if len(prices) >= 2 else None)

        # Flag suspiciously low prices (< 45% of reference)
        safe_prices = []
        for d in m_deals:
            if ref_price and d["price_twd"] < ref_price * 0.45:
                d["trust_level"] = "caution"
                badges = d.setdefault("trust_badges", [])
                if "⚠️ 異常低價請留意" not in badges:
                    badges.insert(0, "⚠️ 異常低價請留意")
            else:
                safe_prices.append(d["price_twd"])

        if not safe_prices:
            continue

        current_low = min(safe_prices)
        prev_low = entry.get("last_low_twd")
        prev_atl = entry.get("all_time_low_twd")
        is_new_atl = prev_atl is None or current_low <= prev_atl

        entry["previous_low_twd"] = prev_low
        entry["last_low_twd"] = current_low
        if is_new_atl:
            entry["all_time_low_twd"] = current_low
            entry["all_time_low_at"] = NOW_ISO

        snaps = entry.get("snapshots") or []
        snaps.append({"date": NOW_ISO[:16], "min_price_twd": current_low})
        entry["snapshots"] = snaps[-30:]
        history["models"][mid] = entry

        price_drop = (prev_low - current_low) if (prev_low and current_low < prev_low) else 0

        for d in m_deals:
            if d["trust_level"] == "caution":
                continue
            if d["price_twd"] == current_low:
                if is_new_atl:
                    d["is_all_time_low"] = True
                if price_drop > 0:
                    d["price_drop_twd"] = price_drop

            target = m.get("target_price_twd")
            hit_budget = target is not None and d["price_twd"] <= target
            hit_new_atl = prev_atl is not None and d["price_twd"] < prev_atl
            if hit_budget or hit_new_atl:
                url = d["url"]
                last_sent_price = prev_notified.get(url)
                # Keep tracking current notified deals; only alert if new or cheaper than last notification
                if last_sent_price is None or d["price_twd"] < last_sent_price:
                    alerts.append({
                        "model_name": m["name"],
                        "title": d["title"],
                        "price_twd": d["price_twd"],
                        "target_price_twd": target,
                        "platform": d["platform"],
                        "trust_badges": d.get("trust_badges") or [],
                        "is_all_time_low": d.get("is_all_time_low", False),
                        "url": url,
                    })
                    new_notified[url] = d["price_twd"]
                else:
                    new_notified[url] = last_sent_price

    history["notified"] = new_notified
    return history, alerts


def send_notifications(alerts: list[dict], models: list[dict], history: dict):
    test_mode = os.environ.get("TEST_NOTIFY", "").lower() == "true"

    if alerts:
        # Keep top 8 cheapest alerts to avoid spam
        alerts.sort(key=lambda x: x["price_twd"])
        top_alerts = alerts[:8]

        lines = [f"⚡ 便宜電子產品追蹤通知（{NOW_ISO[5:16].replace('T', ' ')}）\n"]
        for a in top_alerts:
            badges = " / ".join(a["trust_badges"][:3])
            atl_tag = " 🏆歷史新低" if a["is_all_time_low"] else ""
            lines.append(
                f"• [{a['model_name']}] NT${a['price_twd']:,}{atl_tag} ({a['platform']})\n"
                f"  {a['title'][:55]}\n"
                f"  {('🛡️ ' + badges + ' | ') if badges else ''}{a['url']}"
            )
        message = "\n".join(lines)
    else:
        active_models = [m for m in models if m.get("enabled") is not False]
        header = (
            f"✅ 測試成功！便宜3C看板已正式串接（{NOW_ISO[5:16].replace('T', ' ')}）"
            if test_mode
            else f"📋 便宜3C看板定時更新回報（{NOW_ISO[5:16].replace('T', ' ')}）"
        )
        lines = [header, f"本次掃描 {len(active_models)} 個追蹤型號，目前暫無新的低於預算商品："]
        hist_models = history.get("models") or {}
        for m in active_models[:10]:
            h = hist_models.get(m["id"]) or {}
            budget = f"預算 ≤ NT${int(m['target_price_twd']):,}" if m.get("target_price_twd") else "不限預算"
            off = m.get("official_price_twd") or h.get("official_price_twd")
            off_str = f"｜直營參考價 NT${int(off):,}" if off else ""
            lines.append(f"• {m['name']}（{budget}{off_str}）")
        message = "\n".join(lines)

    discord_url = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
    if not discord_url:
        print("[WARN] DISCORD_WEBHOOK_URL secret is empty or not set!")
    else:
        try:
            embeds = []
            if alerts:
                for a in alerts[:6]:
                    badges = " • ".join(a["trust_badges"][:4]) or "一般賣場"
                    is_atl = a.get("is_all_time_low", False)
                    color = 0xFACC15 if is_atl else 0x10B981
                    prefix = "🏆 [歷史新低] " if is_atl else "🔥 [低於預算] "
                    budget_txt = f"NT${int(a['target_price_twd']):,}" if a.get("target_price_twd") else "不限"
                    embeds.append({
                        "title": f"{prefix}{a['model_name']} — NT${a['price_twd']:,}",
                        "url": a["url"],
                        "description": a["title"][:120],
                        "color": color,
                        "fields": [
                            {"name": "💰 價格", "value": f"**NT${a['price_twd']:,}**", "inline": True},
                            {"name": "🎯 目標預算", "value": budget_txt, "inline": True},
                            {"name": "🛒 平台", "value": a["platform"], "inline": True},
                            {"name": "🛡️ 保障資訊", "value": badges, "inline": False},
                        ],
                        "footer": {"text": f"便宜3C看板 • {NOW_ISO[5:16].replace('T', ' ')}"},
                    })
                discord_payload = {
                    "content": f"⚡ 發現 **{len(alerts)}** 筆符合條件的低價電子產品！",
                    "embeds": embeds,
                }
            else:
                active_models = [m for m in models if m.get("enabled") is not False]
                hist_models = history.get("models") or {}
                desc_lines = []
                for m in active_models[:12]:
                    h = hist_models.get(m["id"]) or {}
                    budget = f"預算 ≤ NT${int(m['target_price_twd']):,}" if m.get("target_price_twd") else "不限預算"
                    off = m.get("official_price_twd") or h.get("official_price_twd")
                    off_str = f"｜直營參考價 NT${int(off):,}" if off else ""
                    desc_lines.append(f"• **{m['name']}**（{budget}{off_str}）")
                embeds.append({
                    "title": "✅ 測試成功！便宜3C看板推播正常" if test_mode else "📋 便宜3C看板定時更新回報",
                    "description": f"本次掃描 **{len(active_models)}** 個追蹤型號，目前暫無新的低於預算商品：\n\n" + ("\n".join(desc_lines) or "尚無啟用型號"),
                    "color": 0x3B82F6,
                    "footer": {"text": f"台灣時間 {NOW_ISO[5:16].replace('T', ' ')} • 下次自動更新：07:35 / 11:35 / 19:35"},
                })
                discord_payload = {"embeds": embeds}

            payload = json.dumps(discord_payload).encode("utf-8")
            req = urllib.request.Request(
                discord_url,
                data=payload,
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "User-Agent": "DiscordBot (https://github.com, 1.0)",
                },
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                print(f"[INFO] Sent Discord embed notification (HTTP {resp.status}).")
        except Exception as e:
            print(f"[WARN] Discord notification failed: {e}")

    tg_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    tg_chat = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if tg_token and tg_chat:
        try:
            tg_url = f"https://api.telegram.org/bot{tg_token}/sendMessage"
            payload = json.dumps({
                "chat_id": tg_chat,
                "text": message[:4000],
                "disable_web_page_preview": True,
            }).encode("utf-8")
            req = urllib.request.Request(tg_url, data=payload, headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=10)
            print("[INFO] Sent Telegram notification.")
        except Exception as e:
            print(f"[WARN] Telegram notification failed: {e}")


def main():
    if not WATCHLIST_PATH.exists():
        print("watchlist.json not found.")
        return

    wl = json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
    models = wl.get("models") or []
    platforms = load_platforms()
    all_deals = []
    official_prices = {}
    platform_stats = {
        "PChome 24h": {"found": 0, "ok": False, "errors": 0},
        "Yahoo 購物中心": {"found": 0, "ok": False, "errors": 0},
        "露天拍賣": {"found": 0, "ok": False, "errors": 0},
        "PTT 二手": {"found": 0, "ok": False, "errors": 0},
    }

    for m in models:
        if m.get("enabled") is False:
            continue
        markets = m.get("markets") or ["tw_ecom", "secondhand", "overseas"]
        if "tw_ecom" in markets:
            pc_deals, off_price = fetch_pchome(m, platform_stats)
            all_deals.extend(pc_deals)
            yh_deals, yh_off = fetch_yahoo_shopping(m, platform_stats)
            all_deals.extend(yh_deals)
            best_off = min([p for p in [off_price, yh_off] if p is not None], default=None)
            if best_off:
                official_prices[m["id"]] = best_off
        if "secondhand" in markets or "tw_ecom" in markets:
            all_deals.extend(fetch_ruten(m, platform_stats))
        if "secondhand" in markets:
            all_deals.extend(fetch_ptt_secondhand(m, platform_stats))
        all_deals.extend(build_direct_lowprice_cards(m, platforms))

    # Deduplicate by URL
    seen = set()
    deduped = []
    for d in all_deals:
        if d["url"] not in seen:
            seen.add(d["url"])
            deduped.append(d)

    history, alerts = flag_anomalies_and_update_history(models, deduped, official_prices)

    # Sort: items with numeric price first (cheapest first), then link cards
    deduped.sort(key=lambda x: (x["price_twd"] is None, x["price_twd"] or 10**9))

    output = {
        "last_updated": NOW_ISO,
        "update_source": "github_actions",
        "next_scheduled": "每日 07:35、11:35 與 19:35 (台灣時間)",
        "platform_stats": platform_stats,
        "deals": deduped,
    }

    DEALS_PATH.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    HISTORY_PATH.write_text(json.dumps(history, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Saved {len(deduped)} deals and updated history at {NOW_ISO}")

    send_notifications(alerts, models, history)


if __name__ == "__main__":
    main()
