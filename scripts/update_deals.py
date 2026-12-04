#!/usr/bin/env python3
"""
Cloud deal fetcher for GitHub Actions (runs every 12h at 08:00 & 20:00 Asia/Taipei).
Uses only Python 3 standard library so no pip install is required.
"""

import json
import re
import html
import urllib.request
import urllib.parse
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WATCHLIST_PATH = ROOT / "data" / "watchlist.json"
DEALS_PATH = ROOT / "data" / "deals.json"

TW_TZ = timezone(timedelta(hours=8))
NOW_ISO = datetime.now(TW_TZ).isoformat(timespec="seconds")

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
}

ACCESSORY_PATTERN = re.compile(
    r"保護殼|保護套|耳罩|海綿|替換|收納盒|收納包|貼膜|保護貼|玻璃貼|充電線|傳輸線|轉接頭|支架|鍵盤膜|防塵塞|貼紙|袋子"
)


def fetch_text(url: str, timeout: int = 12, extra_headers: dict | None = None) -> str:
    hdrs = dict(HEADERS)
    if extra_headers:
        hdrs.update(extra_headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def fetch_pchome(model: dict) -> list[dict]:
    deals = []
    query = model["name"]
    target = model.get("target_price_twd")
    min_price = int(target * 0.25) if target else 300
    encoded = urllib.parse.quote(query)
    url = f"https://ecshweb.pchome.com.tw/search/v3.3/all/results?q={encoded}&page=1&sort=prc/ac"

    try:
        data = json.loads(fetch_text(url))
        prods = data.get("prods") or []
        picked = 0
        for p in prods:
            if picked >= 6:
                break
            price = int(p.get("price") or 0)
            title = (p.get("name") or "").strip()
            if price < min_price or not title:
                continue
            if ACCESSORY_PATTERN.search(title):
                continue
            cond = "refurbished" if re.search(r"福利品|拆封|二手|展示|整新", title) else "new"
            if model.get("condition") == "new" and cond != "new":
                continue
            if model.get("condition") == "used" and cond == "new":
                continue
            orig = p.get("originPrice")
            orig_price = int(orig) if orig and int(orig) > price else None
            deals.append({
                "id": f"pchome-{p.get('Id')}",
                "model_id": model["id"],
                "model_name": model["name"],
                "title": title,
                "price_twd": price,
                "original_price": orig_price,
                "currency_note": "NT$",
                "platform": "PChome 24h",
                "market": "tw_ecom",
                "condition": cond,
                "url": f"https://24h.pchome.com.tw/prod/{p.get('Id')}",
                "found_at": NOW_ISO,
            })
            picked += 1
    except Exception as e:
        print(f"[WARN] PChome failed for {query}: {e}")
    return deals


def extract_ptt_price(text: str) -> int | None:
    # Match patterns like $18000, 18000元, 18,000, 7.5k, 7500
    m = re.search(r"(?:NT\$|NTD|\$|售價|欲售|價格|賣)[^\d]{0,4}(\d{1,2},?\d{3,4})", text, re.I)
    if m:
        val = int(m.group(1).replace(",", ""))
        if 300 <= val <= 300000:
            return val
    m2 = re.search(r"(\d{1,2}(?:\.\d)?)\s*[kK]", text)
    if m2:
        val = int(float(m2.group(1)) * 1000)
        if 300 <= val <= 300000:
            return val
    return None


def fetch_ptt_secondhand(model: dict) -> list[dict]:
    deals = []
    if model.get("condition") == "new":
        return deals

    query = model["name"]
    # Choose relevant PTT boards based on category
    cat = model.get("category", "")
    boards = ["HardwareSale", "MacShop", "mobilesales", "Headphone", "DC_SALE", "Gamesale"]
    if "顯示卡" in cat or "PC" in cat:
        boards = ["HardwareSale", "nb-shopping"]
    elif "筆電" in cat or "平板" in cat:
        boards = ["MacShop", "nb-shopping", "HardwareSale"]
    elif "耳機" in cat or "音訊" in cat:
        boards = ["Headphone", "HardwareSale"]
    elif "手機" in cat:
        boards = ["mobilesales", "MacShop"]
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
            for href, raw_title in link_re.findall(body):
                if picked >= 5:
                    break
                title = html.unescape(raw_title).strip()
                if not re.search(r"\[賣|\[出售|\[販售", title):
                    continue
                if re.search(r"售出|已售|徵", title):
                    continue
                price = extract_ptt_price(title)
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
                    "url": f"https://www.ptt.cc{href}",
                    "found_at": NOW_ISO,
                })
                picked += 1
        except Exception as e:
            print(f"[WARN] PTT {board} failed for {query}: {e}")
    return deals


def build_direct_lowprice_cards(model: dict) -> list[dict]:
    """Always provide direct lowest-price search cards for BigGo & Overseas Amazon."""
    cards = []
    q = urllib.parse.quote(model["name"])
    markets = model.get("markets") or ["tw_ecom", "secondhand", "overseas"]

    if "tw_ecom" in markets:
        cards.append({
            "id": f"link-biggo-{model['id']}",
            "model_id": model["id"],
            "model_name": model["name"],
            "title": f"{model['name']} — BigGo 全網低價即時比價（momo / 蝦皮 / PChome）",
            "price_twd": None,
            "original_price": None,
            "currency_note": "即時比價直連",
            "platform": "BigGo 全網比價",
            "market": "tw_ecom",
            "condition": "new",
            "url": f"https://biggo.com.tw/s/{q}/?sort=lp",
            "found_at": NOW_ISO,
        })

    if "overseas" in markets:
        cards.append({
            "id": f"link-amzus-{model['id']}",
            "model_id": model["id"],
            "model_name": model["name"],
            "title": f"{model['name']} — Amazon US 價格由低到高",
            "price_twd": None,
            "original_price": None,
            "currency_note": "USD（未含運稅）",
            "platform": "Amazon US",
            "market": "overseas",
            "condition": "new",
            "url": f"https://www.amazon.com/s?k={q}&s=price-asc-rank",
            "found_at": NOW_ISO,
        })
        cards.append({
            "id": f"link-amzjp-{model['id']}",
            "model_id": model["id"],
            "model_name": model["name"],
            "title": f"{model['name']} — Amazon JP 日亞價格由低到高",
            "price_twd": None,
            "original_price": None,
            "currency_note": "JPY（未含運稅）",
            "platform": "Amazon JP",
            "market": "overseas",
            "condition": "new",
            "url": f"https://www.amazon.co.jp/s?k={q}&s=price-asc-rank",
            "found_at": NOW_ISO,
        })
    return cards


def main():
    if not WATCHLIST_PATH.exists():
        print("watchlist.json not found.")
        return

    wl = json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
    models = wl.get("models") or []
    all_deals = []

    for m in models:
        if m.get("enabled") is False:
            continue
        markets = m.get("markets") or ["tw_ecom", "secondhand", "overseas"]
        if "tw_ecom" in markets:
            all_deals.extend(fetch_pchome(m))
        if "secondhand" in markets:
            all_deals.extend(fetch_ptt_secondhand(m))
        all_deals.extend(build_direct_lowprice_cards(m))

    # Deduplicate by URL
    seen = set()
    deduped = []
    for d in all_deals:
        if d["url"] not in seen:
            seen.add(d["url"])
            deduped.append(d)

    # Sort: items with numeric price first (cheapest first), then link cards
    deduped.sort(key=lambda x: (x["price_twd"] is None, x["price_twd"] or 10**9))

    output = {
        "last_updated": NOW_ISO,
        "update_source": "github_actions",
        "next_scheduled": "每日 08:00 與 20:00 (台灣時間)",
        "deals": deduped,
    }

    DEALS_PATH.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Saved {len(deduped)} deals at {NOW_ISO}")


if __name__ == "__main__":
    main()
