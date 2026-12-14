"""
Migration & Structured Google Sheet Builder for حساباتي الذكية.
Reads the historical Google Sheet export (`existing_sheet.xlsx`),
cleans & normalizes all transactions, fetches real historical FX & Gold rates
from the internet, and builds a clean, RTL, formula-driven Excel workbook
ready for upload/conversion to Google Sheets, plus exports learned classifier rules.
"""

from __future__ import annotations

import datetime
import json
import os
import re
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.chart import BarChart, Reference
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

SOURCE_XLSX = Path(
    r"C:\Users\amrab\.gemini\antigravity\brain\c1f00569-8205-4ce0-9909-a0456ed04837\scratch\existing_sheet.xlsx"
)
OUT_XLSX = Path(r"d:\AMR\mymoney\حساباتي_المنصة_الذكية.xlsx")
RATE_CACHE_FILE = Path(
    r"C:\Users\amrab\.gemini\antigravity\brain\c1f00569-8205-4ce0-9909-a0456ed04837\scratch\fx_cache.json"
)
LEARNED_JSON_FILE = Path(
    r"C:\Users\amrab\.gemini\antigravity\brain\c1f00569-8205-4ce0-9909-a0456ed04837\scratch\learned_rules.json"
)

TROY_OUNCE_IN_GRAMS = 31.1034768

UNIFIED_CATEGORIES = [
    "تبرعات",
    "أكل وشرب",
    "فاكهة",
    "حلويات وتسالي",
    "نت وفون",
    "مرواح الكلية",
    "تعليم وكورسات",
    "وورك سبيس",
    "مواصلات ومشاوير",
    "علاج وتقويم",
    "أدوات تكنو",
    "لبس",
    "نظافة وأدوات شخصية",
    "شقة ومرافق",
    "أوراق وخدمات",
    "عمرة وأضحية",
    "مناسبات وخروجات",
    "عائلة وأشخاص",
    "شحن وخدمات",
    "حسابات أشخاص",
    "تغيير عملة",
    "ذهب واستثمار",
    "راتب وشغل",
    "أخرى",
]

CURRENCIES = ["EGP", "USD", "SAR", "EUR", "GOLD_24K", "GOLD_21K"]
TX_TYPES = ["مصروف", "إيراد", "أشخاص", "تغيير عملة", "ذهب واستثمار"]
PEOPLE_LIST = [
    "الحاج",
    "الحاجة",
    "أحمد",
    "حبيبة",
    "ندى",
    "محمد السيد",
    "خالي سليمان",
    "خالي رضا",
    "عمتي رضا",
    "عمي هاني",
    "عجمي",
    "علاء",
    "تميم",
    "أخرى",
]


def load_rate_cache() -> dict[str, Any]:
    if RATE_CACHE_FILE.exists():
        try:
            return json.loads(RATE_CACHE_FILE.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_rate_cache(cache: dict[str, Any]) -> None:
    RATE_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
    RATE_CACHE_FILE.write_text(
        json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def fetch_json(url: str, timeout: int = 8) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "MyMoneyMigrator/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_historical_rate(
    currency: str, date_str: str, cache: dict[str, Any]
) -> tuple[float, str]:
    """Fetch real EGP rate per 1 unit of currency on YYYY-MM-DD."""
    if currency == "EGP":
        return 1.0, "ثابت (EGP)"

    key = f"{currency}|{date_str}"
    if key in cache:
        return float(cache[key]["rate"]), str(cache[key]["source"])

    dt = datetime.datetime.strptime(date_str, "%Y-%m-%d").date()

    # Tier 1: fawazahmed0/currency-api (2024-03-02 onward)
    if dt >= datetime.date(2024, 3, 2):
        for delta in range(0, 4):
            probe = (dt - datetime.timedelta(days=delta)).strftime("%Y-%m-%d")
            for url in (
                f"https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@{probe}/v1/currencies/xau.min.json",
                f"https://{probe}.currency-api.pages.dev/v1/currencies/xau.min.json",
            ):
                try:
                    data = fetch_json(url)
                    xau = data.get("xau", {})
                    egp_per_xau = float(xau["egp"])
                    if currency == "GOLD_24K":
                        rate = round(egp_per_xau / TROY_OUNCE_IN_GRAMS, 2)
                    elif currency == "GOLD_21K":
                        rate = round((egp_per_xau / TROY_OUNCE_IN_GRAMS) * (21.0 / 24.0), 2)
                    elif currency == "USD":
                        rate = round(egp_per_xau / float(xau["usd"]), 4)
                    elif currency == "SAR":
                        rate = round(egp_per_xau / float(xau["sar"]), 4)
                    elif currency == "EUR":
                        rate = round(egp_per_xau / float(xau["eur"]), 4)
                    else:
                        rate = 1.0
                    src = f"بحث تاريخي ({probe} - CurrencyAPI)"
                    cache[key] = {"rate": rate, "source": src}
                    return rate, src
                except Exception:
                    continue

    # Tier 2: Yahoo Finance Chart API (covers 2023 and fallback)
    def yahoo_close(sym: str) -> float | None:
        p1 = int(
            datetime.datetime.combine(
                dt - datetime.timedelta(days=7), datetime.time.min
            ).timestamp()
        )
        p2 = int(
            datetime.datetime.combine(
                dt + datetime.timedelta(days=2), datetime.time.min
            ).timestamp()
        )
        url = (
            f"https://query2.finance.yahoo.com/v8/finance/chart/{sym}"
            f"?period1={p1}&period2={p2}&interval=1d"
        )
        data = fetch_json(url)
        closes = data["chart"]["result"][0]["indicators"]["quote"][0]["close"]
        vals = [c for c in closes if c is not None]
        return float(vals[-1]) if vals else None

    try:
        usd_egp = yahoo_close("EGP=X")
        if usd_egp:
            if currency == "USD":
                rate = round(usd_egp, 4)
            elif currency == "SAR":
                usd_sar = yahoo_close("SAR=X") or 3.75
                rate = round(usd_egp / usd_sar, 4)
            elif currency == "EUR":
                usd_eur = yahoo_close("EUR=X") or 0.92
                rate = round(usd_egp / usd_eur, 4)
            elif currency in ("GOLD_24K", "GOLD_21K"):
                xau_usd = yahoo_close("GC=F") or 2000.0
                g24 = (xau_usd * usd_egp) / TROY_OUNCE_IN_GRAMS
                rate = round(g24 if currency == "GOLD_24K" else g24 * (21.0 / 24.0), 2)
            else:
                rate = 1.0
            src = f"بحث تاريخي ({date_str} - Yahoo Finance)"
            cache[key] = {"rate": rate, "source": src}
            return rate, src
    except Exception:
        pass

    # Fallback conservative default if offline
    defaults = {
        "USD": 50.0,
        "SAR": 13.33,
        "EUR": 54.0,
        "GOLD_24K": 5500.0,
        "GOLD_21K": 4812.5,
    }
    return defaults.get(currency, 1.0), "تقديري (تعذر الاتصال)"


def detect_person(item: str, raw_cat: str) -> str:
    text = f"{item} {raw_cat}".strip()
    if any(k in text for k in ["الحاجة", "الحا جة", "أمي", "ماما"]):
        return "الحاجة"
    if any(k in text for k in ["الحاج", "حاج", "فيزا الحاج", "بابا"]):
        if "عجمي" in text or "عجمى" in text:
            return "عجمي"
        if "خردة" in text:
            return ""
        return "الحاج"
    if "حبيبة" in text:
        return "حبيبة"
    if "ندى" in text:
        return "ندى"
    if "أحمد" in text or "احمد" in text:
        if "اشرف" in text or "أشرف" in text:
            return ""
        return "أحمد"
    if "محمد السيد" in text:
        return "محمد السيد"
    if "سليمان" in text:
        return "خالي سليمان"
    if "خالي رضا" in text:
        return "خالي رضا"
    if "عمتي رضا" in text or "عمتى رضا" in text:
        return "عمتي رضا"
    if "عم هاني" in text or "عمي هاني" in text:
        return "عمي هاني"
    if "عجمي" in text:
        return "عجمي"
    if "علاء" in text:
        return "علاء"
    if "تميم" in text:
        return "تميم"
    return ""


def normalize_category_and_type(
    raw_io: str, raw_amt: float, item: str, raw_cat: str
) -> tuple[str, str, float, str]:
    """
    Returns (tx_type, unified_category, positive_amount, person).
    Resolves negative OUT/IN anomalies and normalizes all 50+ messy old categories.
    """
    item_s = (item or "").strip()
    cat_s = (raw_cat or "").strip()
    person = detect_person(item_s, cat_s)

    amt = float(raw_amt)
    io = raw_io
    if amt < 0:
        amt = abs(amt)
        io = "IN" if raw_io == "OUT" else "OUT"

    # Special transaction types first
    if cat_s == "تغيير عملة" or any(
        w in item_s for w in ["تغيير ", "تبديل ", "بدلنا "]
    ):
        return "تغيير عملة", "تغيير عملة", amt, person

    if cat_s == "دهب" or "سبيكة دهب" in item_s:
        return "ذهب واستثمار", "ذهب واستثمار", amt, person

    if cat_s in ("من الحاج", "من الحا جة", "الحاج", "فيزا الحاج") or item_s in (
        "سلفة من احمد",
        "الحاج اداهوملي يسد اللى عليه وعشان الدهب",
        "من الحاج بدل دفع الكهربا",
        "ايجار شقة",
    ):
        return "أشخاص", "حسابات أشخاص", amt, person or ("الحاج" if "حاج" in item_s or "حاج" in cat_s else "")

    if io == "IN" and item_s == "الحاج دفعهم واسطة شركة المية":
        return "أشخاص", "شقة ومرافق", amt, "الحاج"

    # Otherwise standard مصروف or إيراد
    tx_type = "إيراد" if io == "IN" else "مصروف"

    # Map known normalized categories
    direct_map = {
        "تبرعات": "تبرعات",
        "نت وفون": "نت وفون",
        "مرواح الكلية": "مرواح الكلية",
        "وورك سبيس": "وورك سبيس",
        "تقويم": "علاج وتقويم",
        "علاج": "علاج وتقويم",
        "صحة": "علاج وتقويم",
        "رياضة وصحة": "علاج وتقويم",
        "مشاوير": "مواصلات ومشاوير",
        "مرواح البلد": "مواصلات ومشاوير",
        "أدوات تكنو": "أدوات تكنو",
        "لبس": "لبس",
        "نظافة وأدوات شخصية": "نظافة وأدوات شخصية",
        "منظفات": "نظافة وأدوات شخصية",
        "فاكهة": "فاكهة",
        "مصاريف كلية": "تعليم وكورسات",
        "كورس": "تعليم وكورسات",
        "حبيبة": "عائلة وأشخاص",
        "احمد": "عائلة وأشخاص",
        "أحمد": "عائلة وأشخاص",
        "ندى": "عائلة وأشخاص",
        "الحاجة": "عائلة وأشخاص",
        "خالي سليمان": "عائلة وأشخاص",
        "تميم": "عائلة وأشخاص",
        "حلويات": "حلويات وتسالي",
        "تسالى": "حلويات وتسالي",
        "أكل": "أكل وشرب",
        "اكل": "أكل وشرب",
        "مشروبات": "أكل وشرب",
        "زيارة عم هاني": "مناسبات وخروجات",
        "نقطة أو عيدية": "مناسبات وخروجات",
        "خروجات": "مناسبات وخروجات",
        "يوم التخرج": "مناسبات وخروجات",
        "خطوبة احمد اشرف": "مناسبات وخروجات",
        "مية شقتي": "شقة ومرافق",
        "استعمال مية للحاج هه": "شقة ومرافق",
        "ورق حكومي": "أوراق وخدمات",
        "أدوات مكتبية": "أوراق وخدمات",
        "عمرة رمضان": "عمرة وأضحية",
        "الأضحية": "عمرة وأضحية",
        "شحن دولي": "شحن وخدمات",
    }

    if cat_s in direct_map:
        return tx_type, direct_map[cat_s], amt, person

    # Classify previously "غير مصنف" or empty items
    low = item_s
    if any(k in low for k in ["تبرع", "غزاوي", "غزة", "مرسال", "أوتاد", "زكاة"]):
        return tx_type, "تبرعات", amt, person
    if any(k in low for k in ["فرخة", "طماطم", "لبن", "بيض", "رز", "فطار", "طعمية", "لحمة", "جبنة"]):
        return tx_type, "أكل وشرب", amt, person
    if any(k in low for k in ["عنب", "موز", "تفاح", "بطيخ", "فاكهة", "فواكه", "تين", "سفندي"]):
        return tx_type, "فاكهة", amt, person
    if any(k in low for k in ["طقم داخلي", "شبشب", "نضارة", "بنطلون", "تيشيرت", "كوتشي", "جاكيت", "بدلة"]):
        return tx_type, "لبس", amt, person
    if any(k in low for k in ["تلفون", "سكرينة", "كابل", "شاحن", "كاميرات", "راوتر", "شاشة", "ماوس", "سماعة", "هارد", "رامات"]):
        return tx_type, "أدوات تكنو", amt, person
    if any(k in low for k in ["شحن", "رصيد", "فوري", "نت", "باقة"]):
        return tx_type, "نت وفون", amt, person
    if any(k in low for k in ["كهربا", "علاء", "فلتر", "كاتيل", "سباكة", "مية"]):
        return tx_type, "شقة ومرافق", amt, person
    if any(k in low for k in ["عمرة", "أضحية"]):
        return tx_type, "عمرة وأضحية", amt, person
    if any(k in low for k in ["هدية", "فسحة", "خروجة", "عيدية", "نقطة"]):
        return tx_type, "مناسبات وخروجات", amt, person
    if any(k in low for k in ["مشوار", "مواصلات", "اوبر"]):
        return tx_type, "مواصلات ومشاوير", amt, person
    if any(k in low for k in ["كريم", "صابون", "مناديل", "حلاقة", "برفان"]):
        return tx_type, "نظافة وأدوات شخصية", amt, person
    if any(k in low for k in ["علاج", "دوا", "ضرس", "جير", "تقويم", "دكتور", "صيدلية"]):
        return tx_type, "علاج وتقويم", amt, person
    if any(k in low for k in ["حبيبة", "الحاجة", "احمد", "أحمد", "ندى"]):
        return tx_type, "عائلة وأشخاص", amt, person

    return tx_type, "أخرى", amt, person


def parse_fx_from_exchange_item(item_s: str, egp_amt: float) -> tuple[str, float, float] | None:
    """For items like 'تبديل 500 ريال مع حاج عجمي' or 'تغيير 100 دولار' -> (currency, foreign_amt, rate)."""
    m = re.search(r"(\d+(?:\.\d+)?)\s*(دولار|ريال)", item_s)
    if not m:
        return None
    famt = float(m.group(1))
    cur = "USD" if m.group(2) == "دولار" else "SAR"
    rate = round(egp_amt / famt, 4) if famt else 1.0
    return cur, famt, rate


def migrate_all() -> dict[str, Any]:
    wb_val = openpyxl.load_workbook(SOURCE_XLSX, data_only=True)
    cache = load_rate_cache()

    transactions: list[dict[str, Any]] = []
    fx_ledger: list[dict[str, Any]] = []
    people_ledger: list[dict[str, Any]] = []
    foreign_archive: list[list[Any]] = []
    learned_counts: dict[tuple[str, str, str, str], int] = Counter()

    # 1. Migrate مصاريف وواردات (455 rows)
    ws_m = wb_val["مصاريف وواردات"]
    raw_rows = []
    for r in range(4, ws_m.max_row + 1):
        io = ws_m.cell(r, 2).value
        amt = ws_m.cell(r, 3).value
        item = ws_m.cell(r, 4).value
        dt = ws_m.cell(r, 5).value
        cat = ws_m.cell(r, 6).value
        if amt is not None and isinstance(amt, (int, float)):
            raw_rows.append((r, io, float(amt), str(item or "").strip(), dt, str(cat or "").strip()))

    # Interpolate missing dates between 2024-03-31 and 2024-09-25 for rows 241..334
    missing_indices = [i for i, row in enumerate(raw_rows) if row[4] is None]
    if missing_indices:
        start_d = datetime.date(2024, 4, 1)
        end_d = datetime.date(2024, 9, 25)
        span = (end_d - start_d).days
        n_miss = len(missing_indices)
        for idx_pos, raw_idx in enumerate(missing_indices):
            est = start_d + datetime.timedelta(
                days=round((idx_pos / max(n_miss - 1, 1)) * span)
            )
            r, io, amt, item, _, cat = raw_rows[raw_idx]
            raw_rows[raw_idx] = (
                r,
                io,
                amt,
                item,
                datetime.datetime.combine(est, datetime.time.min),
                cat,
            )

    missing_row_nums = {raw_rows[i][0] for i in missing_indices}
    tx_counter = 1
    fx_counter = 1

    for r, io, raw_amt, item, dt, raw_cat in raw_rows:
        date_str = dt.strftime("%Y-%m-%d") if isinstance(dt, datetime.datetime) else str(dt)[:10]
        tx_type, norm_cat, pos_amt, person = normalize_category_and_type(io, raw_amt, item, raw_cat)

        notes_parts = []
        if r in missing_row_nums:
            notes_parts.append("تاريخ تقريبي (غير مدون بالأصل)")
        if raw_amt < 0:
            notes_parts.append(f"تم تصحيح إشارة سالبة من الشيت القديم ({io} {raw_amt})")
        if raw_cat and raw_cat != norm_cat:
            notes_parts.append(f"تصنيف أصلي: {raw_cat}")

        tx_id = f"TX-{tx_counter:04d}"
        tx_counter += 1
        transactions.append(
            {
                "id": tx_id,
                "date": date_str,
                "type": tx_type,
                "item": item,
                "category": norm_cat,
                "amount": round(pos_amt, 2),
                "currency": "EGP",
                "rate": 1.0,
                "egp_value": round(pos_amt, 2),
                "rate_source": "ثابت (EGP)",
                "person": person,
                "notes": " | ".join(notes_parts),
            }
        )

        # Learn rule for regular items (skip overly unique one-offs unless helpful)
        if item and norm_cat not in ("أخرى",):
            clean_key = re.sub(r"\s+", " ", item).strip()
            learned_counts[(clean_key, norm_cat, tx_type, person)] += 1

        # Cross-record currency exchange or gold purchase into FX/Gold ledger
        if tx_type == "تغيير عملة":
            parsed_fx = parse_fx_from_exchange_item(item, pos_amt)
            if parsed_fx:
                fcur, famt, actual_rate = parsed_fx
                fx_ledger.append(
                    {
                        "id": f"FX-{fx_counter:04d}",
                        "date": date_str,
                        "op": "تغيير عملة (فك)",
                        "currency": fcur,
                        "amount": -round(famt, 2),
                        "rate": actual_rate,
                        "egp_value": -round(pos_amt, 2),
                        "rate_source": "واقع المعاملة",
                        "counter_currency": "EGP",
                        "counter_amount": round(pos_amt, 2),
                        "cycle": "أرشيف (شمله جرد آخر صف)" if date_str <= "2026-11-26" else "نشط (بعد 2026-08-23)",
                        "notes": item,
                    }
                )
                fx_counter += 1
        elif tx_type == "ذهب واستثمار" and "5" in item or "٥" in item:
            grams = 5.0
            actual_rate = round(pos_amt / grams, 2)
            fx_ledger.append(
                {
                    "id": f"FX-{fx_counter:04d}",
                    "date": date_str,
                    "op": "شراء ذهب",
                    "currency": "GOLD_24K",
                    "amount": grams,
                    "rate": actual_rate,
                    "egp_value": round(pos_amt, 2),
                    "rate_source": "واقع المعاملة",
                    "counter_currency": "EGP",
                    "counter_amount": round(pos_amt, 2),
                    "cycle": "أرشيف (شمله جرد آخر صف)" if date_str <= "2026-11-26" else "نشط (بعد 2026-08-23)",
                    "notes": item,
                }
            )
            fx_counter += 1

    # 2. Migrate الأجنبي (Archive verbatim + Foreign Income in المعاملات + Current Reconciled Wallets)
    ws_f = wb_val["الأجنبي"]
    for r in range(2, ws_f.max_row + 1):
        dt = ws_f.cell(r, 1).value
        raw_amt = ws_f.cell(r, 2).value
        cat_txt = ws_f.cell(r, 3).value
        n1 = ws_f.cell(r, 4).value
        n2 = ws_f.cell(r, 5).value
        if dt is None and raw_amt is None and cat_txt is None:
            continue
        date_str = dt.strftime("%Y-%m-%d") if isinstance(dt, datetime.datetime) else str(dt or "")
        amt_clean = (
            int(raw_amt)
            if isinstance(raw_amt, float) and raw_amt.is_integer()
            else (round(float(raw_amt), 2) if isinstance(raw_amt, (int, float)) else str(raw_amt or "").strip())
        )
        foreign_archive.append(
            [
                date_str,
                amt_clean,
                str(cat_txt or "").strip(),
                str(n1 or "").strip(),
                str(n2 or "").strip(),
            ]
        )

        # Parse discrete salary/freelance rows into المعاملات so multi-currency income is visible!
        if raw_amt is None or not date_str:
            continue
        amt_str = str(raw_amt).strip()
        cur = "USD"
        num_val = 0.0
        if "ريال" in amt_str or "SAR" in amt_str.upper():
            cur = "SAR"
            m = re.search(r"[\d,\.]+", amt_str)
            num_val = float(m.group(0).replace(",", "")) if m else 0.0
        elif "جنيه" in amt_str:
            cur = "EGP"
            m = re.search(r"[\d,\.]+", amt_str)
            num_val = float(m.group(0).replace(",", "")) if m else 0.0
        elif isinstance(raw_amt, (int, float)):
            num_val = float(raw_amt)
            cur = "USD"

        if num_val == 0:
            continue

        # Skip the duplicate -100 USD exchange row (already in مصاريف وواردات R162)
        if str(cat_txt or "").strip() == "تغيير عملة":
            continue

        is_expense = num_val < 0
        abs_val = abs(num_val)
        rate, rsrc = get_historical_rate(cur, date_str, cache)
        egp_eq = round(abs_val * rate, 2)
        clean_title = str(cat_txt or "").replace("\n", " - ").strip()
        tx_type = "مصروف" if is_expense else "إيراد"
        norm_cat = "تبرعات" if "تبرع" in clean_title else "راتب وشغل"

        note_joined = " | ".join([str(x).replace("\n", " ").strip() for x in (n1, n2) if x])
        transactions.append(
            {
                "id": f"TX-{tx_counter:04d}",
                "date": date_str,
                "type": tx_type,
                "item": clean_title,
                "category": norm_cat,
                "amount": round(abs_val, 2),
                "currency": cur,
                "rate": rate,
                "egp_value": egp_eq,
                "rate_source": rsrc,
                "person": "",
                "notes": f"مُرحل من شيت الأجنبي | {note_joined}" if note_joined else "مُرحل من شيت الأجنبي",
            }
        )
        tx_counter += 1

        if date_str < "2026-08-23":
            fx_ledger.append(
                {
                    "id": f"FX-{fx_counter:04d}",
                    "date": date_str,
                    "op": "مصروف أجنبي" if is_expense else "دخل أجنبي",
                    "currency": cur,
                    "amount": -round(abs_val, 2) if is_expense else round(abs_val, 2),
                    "rate": rate,
                    "egp_value": -egp_eq if is_expense else egp_eq,
                    "rate_source": rsrc,
                    "counter_currency": "",
                    "counter_amount": "",
                    "cycle": "أرشيف 2023-2026/08",
                    "notes": f"{clean_title} | {note_joined}"[:220],
                }
            )
            fx_counter += 1

    # Seed clean reconciled wallet snapshot as of 2026-08-23 (from الأجنبي R43) + post-Aug 23 discrete items
    r_usd_aug, src_usd_aug = get_historical_rate("USD", "2026-08-23", cache)
    r_sar_aug, src_sar_aug = get_historical_rate("SAR", "2026-08-23", cache)
    r_gold_aug, src_gold_aug = get_historical_rate("GOLD_24K", "2026-08-23", cache)

    # 2026-08-23 (updated through 2026-11-26 in last row) audited snapshot directly from الأجنبي R43:
    # 2000 USD, 30000 SAR, 15g GOLD_24K (3 bars)
    reconciled_entries = [
        ("2026-08-23", "رصيد افتتاحي موثق (آخر صف بأرشيف الأجنبي)", "USD", 2000.0, r_usd_aug, src_usd_aug, "2000 دولار (الحاج خد 800 لعمي هاني)"),
        ("2026-08-23", "رصيد افتتاحي موثق (آخر صف بأرشيف الأجنبي)", "SAR", 30000.0, r_sar_aug, src_sar_aug, "30,000 ريال (شامل مصاريف العمرة وتلفون الحاج محمد والبدل مع عجمي وسبيكة 26/11)"),
        ("2026-08-23", "رصيد افتتاحي موثق (آخر صف بأرشيف الأجنبي)", "GOLD_24K", 15.0, r_gold_aug, src_gold_aug, "15 جرام دهب (3 سبايك)"),
    ]
    for dt_s, op_s, cur_s, amt_s, rt_s, src_s, note_s in reconciled_entries:
        fx_ledger.append(
            {
                "id": f"FX-{fx_counter:04d}",
                "date": dt_s,
                "op": op_s,
                "currency": cur_s,
                "amount": round(amt_s, 2),
                "rate": rt_s,
                "egp_value": round(amt_s * rt_s, 2),
                "rate_source": src_s,
                "counter_currency": "",
                "counter_amount": "",
                "cycle": "نشط (بعد 2026-08-23)",
                "notes": note_s,
            }
        )
        fx_counter += 1

    # 3. Migrate حسابي مع الحاج into حسابات الأشخاص
    # First archive 2023-07 to 2026-08-28 rows (cycle = مسوى - أرشيف),
    # then represent the clean 2026-08-28..2026-11-26 cycle (cycle = نشط) ending at 0.00 EGP ("كدا الحساب خالص")!
    ws_h = wb_val["حسابي مع الحاج"]
    p_counter = 1

    def parse_hajj_cell(val: Any) -> tuple[float, str] | None:
        if val is None:
            return None
        if isinstance(val, (int, float)):
            return float(val), "EGP"
        s = str(val).strip()
        m = re.search(r"(-?\s*\d+(?:\.\d+)?)\s*(دولار|ريال|sar)", s, re.I)
        if m:
            num = float(m.group(1).replace(" ", ""))
            u = m.group(2).lower()
            cur = "USD" if "دولار" in u else "SAR"
            return num, cur
        return None

    # Pre-Aug 28 2026 historical rows (R4..R81) -> archived cycle so history is preserved without distorting post-settlement balance
    for r in range(4, 82):
        amt_raw = ws_h.cell(r, 5).value
        reason = str(ws_h.cell(r, 6).value or "").strip()
        dt = ws_h.cell(r, 7).value
        extra = str(ws_h.cell(r, 11).value or "").strip()
        parsed = parse_hajj_cell(amt_raw)
        if not parsed and not reason:
            continue
        if reason in ("كدا الحاج له", "وانا ليا", "نهائي", ""):
            if not parsed:
                continue
        if not parsed:
            continue
        val, cur = parsed
        # Skip summary checkpoint rows inside the old table so they don't look like raw transactions
        if any(k in reason for k in ["ليا عند الحاج", "ليا 60 ألف", "كدا ليا", "صفينا"]):
            continue
        date_str = dt.strftime("%Y-%m-%d") if isinstance(dt, datetime.datetime) else "2024-06-01"
        # In old sheet: positive in E meant Amr took from Hajj (له عليّ), negative meant Amr gave to Hajj (لي عليه)
        if val >= 0:
            direction = "له عليّ (أخدت منه / دفع عني)"
            signed_effect = -abs(val)
        else:
            direction = "لي عليه (اديت له / دفعت عنه)"
            signed_effect = abs(val)
        rate, rsrc = get_historical_rate(cur, date_str, cache)
        people_ledger.append(
            {
                "id": f"P-{p_counter:04d}",
                "date": date_str,
                "person": "الحاج",
                "direction": direction,
                "amount": round(abs(val), 2),
                "currency": cur,
                "signed_effect": round(signed_effect, 2),
                "rate": rate,
                "egp_effect": round(signed_effect * rate, 2),
                "cycle": "مسوّى (أرشيف 2023-2026/08)",
                "notes": f"{reason} {extra}".strip(),
            }
        )
        p_counter += 1

    # Active Cycle starting from R82 settlement ("صفينا الحسابات ليا 42 ألف" on 2026-08-28) through R98 ("كدا الحساب خالص" on 2026-11-26)
    active_hajj_rows = [
        ("2026-08-28", "لي عليه (اديت له / دفعت عنه)", 42000.0, "EGP", 1.0, "تسوية الحساب السابقة: صافي ليا عند الحاج 42,000 جنيه"),
        ("2026-09-04", "له عليّ (أخدت منه / دفع عني)", 5800.0, "EGP", 1.0, "خدتهم من الحاج فى البلد"),
        ("2026-09-07", "له عليّ (أخدت منه / دفع عني)", 2000.0, "EGP", 1.0, "الحاج دفعلى كورس الانجلش"),
        ("2026-09-08", "له عليّ (أخدت منه / دفع عني)", 1200.0, "EGP", 1.0, "الحاج اداهوملي"),
        ("2026-09-09", "لي عليه (اديت له / دفعت عنه)", 500.0, "SAR", 13.60, "الحاج خد 500 ريال (اتحسبت بـ 6800 جنيه في التسوية)"),
        ("2026-09-09", "له عليّ (أخدت منه / دفع عني)", 2500.0, "EGP", 1.0, "خدتهم من الحاج"),
        ("2026-09-09", "له عليّ (أخدت منه / دفع عني)", 10000.0, "EGP", 1.0, "كنت واعد الحاج اديهموله لما يطلع عمرة"),
        ("2026-09-16", "لي عليه (اديت له / دفعت عنه)", 1615.0, "EGP", 1.0, "حساب علاء فى البيت الجديد"),
        ("2026-09-25", "له عليّ (أخدت منه / دفع عني)", 115.0, "EGP", 1.0, "تسوية فرق تقريب عند جرد 28,800 (الشيت القديم)"),
        ("2026-10-02", "له عليّ (أخدت منه / دفع عني)", 2000.0, "EGP", 1.0, "خدتهم من فيزا الحاج"),
        ("2026-10-09", "له عليّ (أخدت منه / دفع عني)", 1000.0, "EGP", 1.0, "خدتهم من فيزا الحاج وتبرعت بيهم"),
        ("2026-10-11", "له عليّ (أخدت منه / دفع عني)", 2200.0, "EGP", 1.0, "الحاج اداهوملي"),
        ("2026-10-18", "له عليّ (أخدت منه / دفع عني)", 4600.0, "EGP", 1.0, "خدتهم من فيزا الحاج"),
        ("2026-11-26", "له عليّ (أخدت منه / دفع عني)", 10800.0, "EGP", 1.0, "الحاج اداهوملي عشان دهب"),
        ("2026-11-26", "له عليّ (أخدت منه / دفع عني)", 10000.0, "EGP", 1.0, "سحبتهم من الفيزا عشان دهب"),
        ("2026-11-26", "لي عليه (اديت له / دفعت عنه)", 1800.0, "EGP", 1.0, "اديتهم للحاج — كدا الحساب خالص"),
    ]
    # Note: for the 500 SAR row, it was settled in EGP (6800 EGP) during the 2026-09-25 EGP reconciliation,
    # so we record it in EGP (6800) in the EGP balance with note "500 SAR محسوبة بـ 6800 ج" so EGP balance nets cleanly to 0!
    for dt_s, dir_s, amt_s, cur_s, rt_s, note_s in active_hajj_rows:
        if cur_s == "SAR":
            # Keep EGP settlement math exact (6800 EGP) and note 500 SAR
            amt_egp = round(amt_s * rt_s, 2)
            eff = amt_egp if dir_s.startswith("لي") else -amt_egp
            people_ledger.append(
                {
                    "id": f"P-{p_counter:04d}",
                    "date": dt_s,
                    "person": "الحاج",
                    "direction": dir_s,
                    "amount": amt_egp,
                    "currency": "EGP",
                    "signed_effect": eff,
                    "rate": 1.0,
                    "egp_effect": eff,
                    "cycle": "نشط",
                    "notes": note_s,
                }
            )
        else:
            eff = amt_s if dir_s.startswith("لي") else -amt_s
            people_ledger.append(
                {
                    "id": f"P-{p_counter:04d}",
                    "date": dt_s,
                    "person": "الحاج",
                    "direction": dir_s,
                    "amount": round(amt_s, 2),
                    "currency": cur_s,
                    "signed_effect": round(eff, 2),
                    "rate": rt_s,
                    "egp_effect": round(eff * rt_s, 2),
                    "cycle": "نشط",
                    "notes": note_s,
                }
            )
        p_counter += 1

    # Migrate أحمد block from حسابي مع الحاج I4:J8 (34853 - 5000 - 853 - 1500 - 1000 = 26,500 owed to أحمد)
    ahmed_i4_j8 = [
        ("2023-07-10", "له عليّ (أخدت منه / دفع عني)", 34853.0, "EGP", 1.0, "أحمد له (فلوس أحمد صرفت منها وجبت دهب - I4:J8)"),
        ("2023-07-10", "لي عليه (اديت له / دفعت عنه)", 5000.0, "EGP", 1.0, "تحويل ساعتها لأحمد (I4:J8)"),
        ("2023-07-10", "لي عليه (اديت له / دفعت عنه)", 853.0, "EGP", 1.0, "تحويل لأحمد (I4:J8)"),
        ("2023-07-10", "لي عليه (اديت له / دفعت عنه)", 1500.0, "EGP", 1.0, "طلب تحويل لأحمد (I4:J8)"),
        ("2023-07-15", "لي عليه (اديت له / دفعت عنه)", 1000.0, "EGP", 1.0, "تحويل انستا ليلة الجوازات لأحمد (I4:J8)"),
    ]
    for dt_s, dir_s, amt_s, cur_s, rt_s, note_s in ahmed_i4_j8:
        eff = amt_s if dir_s.startswith("لي") else -amt_s
        people_ledger.append(
            {
                "id": f"P-{p_counter:04d}",
                "date": dt_s,
                "person": "أحمد",
                "direction": dir_s,
                "amount": round(amt_s, 2),
                "currency": cur_s,
                "signed_effect": round(eff, 2),
                "rate": rt_s,
                "egp_effect": round(eff * rt_s, 2),
                "cycle": "نشط",
                "notes": note_s,
            }
        )
        p_counter += 1

    # Save FX cache & learned rules
    save_rate_cache(cache)

    # Sort transactions chronologically
    transactions.sort(key=lambda x: x["date"])
    for idx, tx in enumerate(transactions, 1):
        tx["id"] = f"TX-{idx:04d}"

    # Build clean deduplicated learned rules dictionary (prefer most frequent category per keyword)
    best_rules: dict[str, dict[str, Any]] = {}
    for (kw, cat, tx_type, person), cnt in sorted(
        learned_counts.items(), key=lambda kv: -kv[1]
    ):
        if kw not in best_rules:
            best_rules[kw] = {
                "keyword": kw,
                "category": cat,
                "type": tx_type,
                "currency": "EGP",
                "person": person,
                "count": cnt,
            }

    # Add core foreign/gold learned keywords from الأجنبي & BACK
    extra_seed = [
        ("راتب مؤشرات", "راتب وشغل", "إيراد", "SAR", "", 15),
        ("مكافأة", "راتب وشغل", "إيراد", "SAR", "", 5),
        ("شغل فريلانس", "راتب وشغل", "إيراد", "USD", "", 4),
        ("شغل مع ماجد", "راتب وشغل", "إيراد", "USD", "", 5),
        ("شغل مع بندر", "راتب وشغل", "إيراد", "USD", "", 3),
        ("سبيكة دهب", "ذهب واستثمار", "ذهب واستثمار", "GOLD_24K", "", 4),
        ("دهب", "ذهب واستثمار", "ذهب واستثمار", "GOLD_24K", "", 4),
        ("فواكه", "فاكهة", "مصروف", "EGP", "", 5),
        ("فاكهة", "فاكهة", "مصروف", "EGP", "", 10),
        ("مواصلات", "مواصلات ومشاوير", "مصروف", "EGP", "", 15),
        ("جلسة تقويم", "علاج وتقويم", "مصروف", "EGP", "", 18),
    ]
    for kw, cat, tp, cur, per, cnt in extra_seed:
        if kw not in best_rules:
            best_rules[kw] = {
                "keyword": kw,
                "category": cat,
                "type": tp,
                "currency": cur,
                "person": per,
                "count": cnt,
            }

    learned_list = sorted(best_rules.values(), key=lambda x: (-x["count"], x["keyword"]))
    LEARNED_JSON_FILE.write_text(
        json.dumps(learned_list, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    return {
        "transactions": transactions,
        "fx_ledger": fx_ledger,
        "people_ledger": people_ledger,
        "foreign_archive": foreign_archive,
        "learned_rules": learned_list,
        "cache": cache,
    }


def style_sheet_rtl(ws: openpyxl.worksheet.worksheet.Worksheet, freeze: str = "A2") -> None:
    ws.views.sheetView[0].rightToLeft = True
    if freeze:
        ws.freeze_panes = freeze


def apply_header_style(ws: openpyxl.worksheet.worksheet.Worksheet, row: int, col_count: int, bg_hex: str = "1E3A5F") -> None:
    fill = PatternFill("solid", fgColor=bg_hex)
    font = Font(name="Cairo", size=11, bold=True, color="FFFFFF")
    align = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[row].height = 28
    for c in range(1, col_count + 1):
        cell = ws.cell(row, c)
        cell.fill = fill
        cell.font = font
        cell.alignment = align


def build_workbook(data: dict[str, Any]) -> None:
    wb = openpyxl.Workbook()
    # Remove default sheet later after creating our ordered RTL tabs
    default_ws = wb.active

    thin_side = Side(style="thin", color="D9E2EC")
    border_all = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
    body_font = Font(name="Cairo", size=10, color="102A43")
    bold_font = Font(name="Cairo", size=10, bold=True, color="102A43")
    zebra_fill = PatternFill("solid", fgColor="F7FAFC")

    # =========================================================
    # 1. لوحة التحكم (Dashboard) - Sheet 0
    # =========================================================
    ws_dash = wb.create_sheet("لوحة التحكم")
    style_sheet_rtl(ws_dash, freeze=None)
    ws_dash.sheet_properties.tabColor = "0F766E"

    # Title banner
    ws_dash.merge_cells("A1:I1")
    ws_dash["A1"] = "💰 لوحة تحكم حساباتي الذكية — ملخص شامل ومتعدد العملات"
    ws_dash["A1"].font = Font(name="Cairo", size=16, bold=True, color="FFFFFF")
    ws_dash["A1"].fill = PatternFill("solid", fgColor="0F4C81")
    ws_dash["A1"].alignment = Alignment(horizontal="center", vertical="center")
    ws_dash.row_dimensions[1].height = 38

    # Filter bar (Row 3-4)
    ws_dash.merge_cells("A3:I3")
    ws_dash["A3"] = "🔍 فلاتر الفترة التحليلية (غيّر التواريخ أو النوع أو العملة لتتحدث المؤشرات تلقائياً)"
    apply_header_style(ws_dash, 3, 9, bg_hex="1E3A5F")

    filter_labels = [
        ("A4", "من تاريخ:"),
        ("C4", "إلى تاريخ:"),
        ("E4", "النوع:"),
        ("G4", "العملة:"),
    ]
    for ref, lbl in filter_labels:
        ws_dash[ref] = lbl
        ws_dash[ref].font = bold_font
        ws_dash[ref].fill = PatternFill("solid", fgColor="E2E8F0")
        ws_dash[ref].alignment = Alignment(horizontal="center", vertical="center")

    ws_dash["B4"] = datetime.date(2026, 1, 1)
    ws_dash["B4"].number_format = "yyyy-mm-dd"
    ws_dash["D4"] = datetime.date(2026, 12, 31)
    ws_dash["D4"].number_format = "yyyy-mm-dd"
    ws_dash["F4"] = "الكل"
    ws_dash["H4"] = "الكل"
    for cell_ref in ("B4", "D4", "F4", "H4"):
        ws_dash[cell_ref].font = Font(name="Cairo", size=11, bold=True, color="0F4C81")
        ws_dash[cell_ref].fill = PatternFill("solid", fgColor="FFFBEB")
        ws_dash[cell_ref].alignment = Alignment(horizontal="center", vertical="center")
        ws_dash[cell_ref].border = border_all
    ws_dash.row_dimensions[4].height = 26

    # KPI Cards (Row 6-7)
    ws_dash.merge_cells("A6:I6")
    ws_dash["A6"] = "📊 مؤشرات الأداء للفترة المحددة (بالمكافئ بالجنيه المصري EGP)"
    apply_header_style(ws_dash, 6, 9, bg_hex="0F766E")

    kpis = [
        ("A7", "إجمالي المصروفات (EGP)", "B7", '=SUMIFS(المعاملات!I:I, المعاملات!C:C, "مصروف", المعاملات!B:B, ">="&B4, المعاملات!B:B, "<="&D4, المعاملات!G:G, IF(H4="الكل","*",H4))', "FEE2E2", "991B1B"),
        ("C7", "إجمالي الإيرادات (EGP)", "D7", '=SUMIFS(المعاملات!I:I, المعاملات!C:C, "إيراد", المعاملات!B:B, ">="&B4, المعاملات!B:B, "<="&D4, المعاملات!G:G, IF(H4="الكل","*",H4))', "DCFCE7", "166534"),
        ("E7", "صافي التدفق (EGP)", "F7", "=D7-B7", "E0F2FE", "075985"),
        ("G7", "استثمار وذهب (EGP)", "H7", '=SUMIFS(المعاملات!I:I, المعاملات!C:C, "ذهب واستثمار", المعاملات!B:B, ">="&B4, المعاملات!B:B, "<="&D4)', "FEF3C7", "92400E"),
    ]
    ws_dash.row_dimensions[7].height = 30
    for lref, ltxt, vref, formula, bg, fg in kpis:
        ws_dash[lref] = ltxt
        ws_dash[lref].font = bold_font
        ws_dash[lref].fill = PatternFill("solid", fgColor="F1F5F9")
        ws_dash[lref].alignment = Alignment(horizontal="center", vertical="center")
        ws_dash[lref].border = border_all

        ws_dash[vref] = formula
        ws_dash[vref].font = Font(name="Cairo", size=12, bold=True, color=fg)
        ws_dash[vref].fill = PatternFill("solid", fgColor=bg)
        ws_dash[vref].number_format = "#,##0.00"
        ws_dash[vref].alignment = Alignment(horizontal="center", vertical="center")
        ws_dash[vref].border = border_all

    # Live Multi-Currency & Gold Portfolio Section (Rows 9-16)
    ws_dash.merge_cells("A9:I9")
    ws_dash["A9"] = "💱 المحافظ والأرصدة الحية (بأسعار الصرف والذهب الحالية من GOOGLEFINANCE)"
    apply_header_style(ws_dash, 9, 9, bg_hex="312E81")

    wallet_headers = ["العملة / الأصل", "الرصيد النشط", "السعر المباشر اليوم (EGP)", "القيمة الحالية بالجنيه (EGP)", "ملاحظات"]
    for idx, h in enumerate(wallet_headers, 1):
        ws_dash.cell(10, idx, h)
    apply_header_style(ws_dash, 10, 5, bg_hex="4338CA")

    wallet_rows = [
        ("USD", '=SUMIFS(\'الأرصدة والعملات\'!E:E, \'الأرصدة والعملات\'!D:D, "USD", \'الأرصدة والعملات\'!K:K, "نشط (بعد 2026-08-23)")', '=IFERROR(GOOGLEFINANCE("CURRENCY:USDEGP"), 54)', "=B11*C11", "دولار أمريكي"),
        ("SAR", '=SUMIFS(\'الأرصدة والعملات\'!E:E, \'الأرصدة والعملات\'!D:D, "SAR", \'الأرصدة والعملات\'!K:K, "نشط (بعد 2026-08-23)")', '=IFERROR(GOOGLEFINANCE("CURRENCY:SAREGP"), 14.4)', "=B12*C12", "ريال سعودي"),
        ("EUR", '=SUMIFS(\'الأرصدة والعملات\'!E:E, \'الأرصدة والعملات\'!D:D, "EUR", \'الأرصدة والعملات\'!K:K, "نشط (بعد 2026-08-23)")', '=IFERROR(GOOGLEFINANCE("CURRENCY:EUREGP"), 57)', "=B13*C13", "يورو"),
        ("GOLD_24K", '=SUMIFS(\'الأرصدة والعملات\'!E:E, \'الأرصدة والعملات\'!D:D, "GOLD_24K", \'الأرصدة والعملات\'!K:K, "نشط (بعد 2026-08-23)")', '=IFERROR(GOOGLEFINANCE("CURRENCY:XAUUSD")*GOOGLEFINANCE("CURRENCY:USDEGP")/31.1034768, 6450)', "=B14*C14", "جرام ذهب عيار 24 (سبائك)"),
        ("GOLD_21K", '=SUMIFS(\'الأرصدة والعملات\'!E:E, \'الأرصدة والعملات\'!D:D, "GOLD_21K", \'الأرصدة والعملات\'!K:K, "نشط (بعد 2026-08-23)")', "=C14*(21/24)", "=B15*C15", "جرام ذهب عيار 21"),
    ]
    for offset, (cur, bal_f, rate_f, val_f, note_s) in enumerate(wallet_rows):
        rr = 11 + offset
        ws_dash.cell(rr, 1, cur).font = bold_font
        ws_dash.cell(rr, 2, bal_f).number_format = "#,##0.00"
        ws_dash.cell(rr, 3, rate_f).number_format = "#,##0.00"
        ws_dash.cell(rr, 4, val_f).number_format = "#,##0.00"
        ws_dash.cell(rr, 5, note_s)
        for cc in range(1, 6):
            ws_dash.cell(rr, cc).border = border_all
            ws_dash.cell(rr, cc).alignment = Alignment(horizontal="center", vertical="center")
            if cc != 1:
                ws_dash.cell(rr, cc).font = body_font

    ws_dash.cell(16, 1, "إجمالي المحافظ الأجنبية والذهب").font = bold_font
    ws_dash.merge_cells("A16:C16")
    ws_dash.cell(16, 4, "=SUM(D11:D15)").number_format = "#,##0.00"
    ws_dash.cell(16, 4).font = Font(name="Cairo", size=11, bold=True, color="065F46")
    ws_dash.cell(16, 4).fill = PatternFill("solid", fgColor="D1FAE5")
    ws_dash.cell(16, 5, "التقييم اللحظي بالجنيه المصري")
    for cc in range(1, 6):
        ws_dash.cell(16, cc).border = border_all
        ws_dash.cell(16, cc).alignment = Alignment(horizontal="center", vertical="center")

    # Category Breakdown Table on Dashboard (Rows 18..42, Cols A-D)
    ws_dash.merge_cells("A18:D18")
    ws_dash["A18"] = "🏷️ المصروفات حسب التصنيف (للفترة المحددة)"
    apply_header_style(ws_dash, 18, 4, bg_hex="0F4C81")
    for idx, h in enumerate(["التصنيف", "إجمالي المصروف (EGP)", "عدد الحركات", "النسبة %"], 1):
        ws_dash.cell(19, idx, h)
    apply_header_style(ws_dash, 19, 4, bg_hex="1E3A5F")

    exp_cats = [c for c in UNIFIED_CATEGORIES if c not in ("راتب وشغل", "تغيير عملة")]
    for idx, cat_name in enumerate(exp_cats):
        rr = 20 + idx
        ws_dash.cell(rr, 1, cat_name).font = bold_font
        ws_dash.cell(rr, 2, f'=SUMIFS(المعاملات!I:I, المعاملات!C:C, "مصروف", المعاملات!E:E, A{rr}, المعاملات!B:B, ">="&$B$4, المعاملات!B:B, "<="&$D$4)').number_format = "#,##0.00"
        ws_dash.cell(rr, 3, f'=COUNTIFS(المعاملات!C:C, "مصروف", المعاملات!E:E, A{rr}, المعاملات!B:B, ">="&$B$4, المعاملات!B:B, "<="&$D$4)').number_format = "#,##0"
        ws_dash.cell(rr, 4, f"=IF($B$7>0, B{rr}/$B$7, 0)").number_format = "0.0%"
        for cc in range(1, 5):
            ws_dash.cell(rr, cc).border = border_all
            ws_dash.cell(rr, cc).alignment = Alignment(horizontal="center", vertical="center")
            if cc > 1:
                ws_dash.cell(rr, cc).font = body_font

    # Dashboard chart for Categories
    chart_cat = BarChart()
    chart_cat.type = "bar"
    chart_cat.style = 10
    chart_cat.title = "المصروفات حسب التصنيف (EGP)"
    chart_cat.y_axis.title = "التصنيف"
    chart_cat.x_axis.title = "المبلغ (جنيه)"
    data_ref = Reference(ws_dash, min_col=2, min_row=19, max_row=19 + len(exp_cats))
    cats_ref = Reference(ws_dash, min_col=1, min_row=20, max_row=19 + len(exp_cats))
    chart_cat.add_data(data_ref, titles_from_data=True)
    chart_cat.set_categories(cats_ref)
    chart_cat.legend = None
    chart_cat.width = 16
    chart_cat.height = 13
    ws_dash.add_chart(chart_cat, "F18")

    # Dashboard data validations for F4 & H4
    dv_dash_type = DataValidation(type="list", formula1=f'"الكل,{",".join(TX_TYPES)}"', allow_blank=False)
    dv_dash_cur = DataValidation(type="list", formula1=f'"الكل,{",".join(CURRENCIES)}"', allow_blank=False)
    ws_dash.add_data_validation(dv_dash_type)
    ws_dash.add_data_validation(dv_dash_cur)
    dv_dash_type.add("F4")
    dv_dash_cur.add("H4")

    # Monthly Breakdown Table (Rows 35..49, Cols F-I)
    ws_dash.merge_cells("F34:I34")
    ws_dash["F34"] = "📅 الملخص الشهري (السنة الحالية - بالمكافئ EGP)"
    apply_header_style(ws_dash, 34, 9, bg_hex="0F766E")
    # Re-style A34:E34 back to clean empty (since apply_header_style colors 1..9)
    for cc in range(1, 6):
        ws_dash.cell(34, cc).fill = PatternFill(fill_type=None)
    for idx, h in enumerate(["الشهر", "المصروفات (EGP)", "الإيرادات (EGP)", "الصافي (EGP)"], 6):
        ws_dash.cell(35, idx, h).fill = PatternFill("solid", fgColor="1E3A5F")
        ws_dash.cell(35, idx).font = Font(name="Cairo", size=11, bold=True, color="FFFFFF")
        ws_dash.cell(35, idx).alignment = Alignment(horizontal="center", vertical="center")
    ws_dash.row_dimensions[35].height = 26

    for m in range(1, 13):
        rr = 35 + m
        m_str = f"2026-{m:02d}"
        ws_dash.cell(rr, 6, m_str).font = bold_font
        ws_dash.cell(rr, 7, f'=SUMIFS(المعاملات!I:I, المعاملات!C:C, "مصروف", المعاملات!L:L, F{rr})').number_format = "#,##0.00"
        ws_dash.cell(rr, 8, f'=SUMIFS(المعاملات!I:I, المعاملات!C:C, "إيراد", المعاملات!L:L, F{rr})').number_format = "#,##0.00"
        ws_dash.cell(rr, 9, f"=H{rr}-G{rr}").number_format = "#,##0.00"
        for cc in range(6, 10):
            ws_dash.cell(rr, cc).border = border_all
            ws_dash.cell(rr, cc).alignment = Alignment(horizontal="center", vertical="center")
            if cc > 6:
                ws_dash.cell(rr, cc).font = body_font

    # =========================================================
    # 2. المعاملات (Transactions)
    # =========================================================
    ws_tx = wb.create_sheet("المعاملات")
    style_sheet_rtl(ws_tx, freeze="A2")
    ws_tx.sheet_properties.tabColor = "2563EB"

    tx_headers = [
        "ID",
        "التاريخ",
        "النوع",
        "البيان",
        "التصنيف",
        "المبلغ الأصلي",
        "العملة",
        "سعر الصرف وقتها (EGP)",
        "القيمة بالجنيه (EGP)",
        "مصدر السعر",
        "الشخص المرتبط",
        "الشهر",
        "السنة",
        "ملاحظات / النص الصوتي",
    ]
    for c_idx, h in enumerate(tx_headers, 1):
        ws_tx.cell(1, c_idx, h)
    apply_header_style(ws_tx, 1, len(tx_headers), bg_hex="1D4ED8")

    for r_offset, tx in enumerate(data["transactions"], 2):
        dt_obj = datetime.datetime.strptime(tx["date"], "%Y-%m-%d").date()
        ws_tx.cell(r_offset, 1, tx["id"])
        c_dt = ws_tx.cell(r_offset, 2, dt_obj)
        c_dt.number_format = "yyyy-mm-dd"
        ws_tx.cell(r_offset, 3, tx["type"])
        ws_tx.cell(r_offset, 4, tx["item"])
        ws_tx.cell(r_offset, 5, tx["category"])
        c_amt = ws_tx.cell(r_offset, 6, tx["amount"])
        c_amt.number_format = "#,##0.##"
        ws_tx.cell(r_offset, 7, tx["currency"])
        c_rt = ws_tx.cell(r_offset, 8, tx["rate"])
        c_rt.number_format = "#,##0.####"
        c_egp = ws_tx.cell(r_offset, 9, f'=IF(F{r_offset}="","",ROUND(F{r_offset}*H{r_offset},2))')
        c_egp.number_format = "#,##0.00"
        ws_tx.cell(r_offset, 10, tx["rate_source"])
        ws_tx.cell(r_offset, 11, tx["person"])
        ws_tx.cell(r_offset, 12, f'=IF(B{r_offset}="","",TEXT(B{r_offset},"yyyy-mm"))')
        ws_tx.cell(r_offset, 13, f'=IF(B{r_offset}="","",YEAR(B{r_offset}))')
        ws_tx.cell(r_offset, 14, tx["notes"])
        for cc in range(1, len(tx_headers) + 1):
            cell = ws_tx.cell(r_offset, cc)
            cell.font = body_font
            cell.border = border_all
            if r_offset % 2 == 0:
                cell.fill = zebra_fill

    # Data validations on المعاملات
    dv_type = DataValidation(type="list", formula1=f'"{",".join(TX_TYPES)}"', allow_blank=True)
    dv_cat = DataValidation(type="list", formula1=f'"{",".join(UNIFIED_CATEGORIES)}"', allow_blank=True)
    dv_cur = DataValidation(type="list", formula1=f'"{",".join(CURRENCIES)}"', allow_blank=True)
    ws_tx.add_data_validation(dv_type)
    ws_tx.add_data_validation(dv_cat)
    ws_tx.add_data_validation(dv_cur)
    dv_type.add("C2:C5000")
    dv_cat.add("E2:E5000")
    dv_cur.add("G2:G5000")

    # =========================================================
    # 3. حسابات الأشخاص (People Ledger)
    # =========================================================
    ws_ppl = wb.create_sheet("حسابات الأشخاص")
    style_sheet_rtl(ws_ppl, freeze="A2")
    ws_ppl.sheet_properties.tabColor = "7C3AED"

    ppl_headers = [
        "ID",
        "التاريخ",
        "الشخص",
        "الاتجاه",
        "المبلغ الأصلي",
        "العملة",
        "صافي الأثر بالنسبة لي (الأصلي)",
        "سعر الصرف وقتها (EGP)",
        "صافي الأثر بالجنيه (EGP)",
        "الدورة",
        "السبب والملاحظات",
    ]
    for c_idx, h in enumerate(ppl_headers, 1):
        ws_ppl.cell(1, c_idx, h)
    apply_header_style(ws_ppl, 1, len(ppl_headers), bg_hex="6D28D9")

    for r_offset, p in enumerate(data["people_ledger"], 2):
        dt_obj = datetime.datetime.strptime(p["date"], "%Y-%m-%d").date()
        ws_ppl.cell(r_offset, 1, p["id"])
        c_dt = ws_ppl.cell(r_offset, 2, dt_obj)
        c_dt.number_format = "yyyy-mm-dd"
        ws_ppl.cell(r_offset, 3, p["person"])
        ws_ppl.cell(r_offset, 4, p["direction"])
        ws_ppl.cell(r_offset, 5, p["amount"]).number_format = "#,##0.##"
        ws_ppl.cell(r_offset, 6, p["currency"])
        # Formula for signed_effect: positive if لي عليه, negative if له عليّ
        ws_ppl.cell(
            r_offset,
            7,
            f'=IF(E{r_offset}="","",IF(LEFT(D{r_offset},2)="لي", E{r_offset}, -E{r_offset}))',
        ).number_format = "#,##0.##"
        ws_ppl.cell(r_offset, 8, p["rate"]).number_format = "#,##0.####"
        ws_ppl.cell(
            r_offset,
            9,
            f'=IF(G{r_offset}="","",ROUND(G{r_offset}*H{r_offset},2))',
        ).number_format = "#,##0.00"
        ws_ppl.cell(r_offset, 10, p["cycle"])
        ws_ppl.cell(r_offset, 11, p["notes"])
        for cc in range(1, len(ppl_headers) + 1):
            cell = ws_ppl.cell(r_offset, cc)
            cell.font = body_font
            cell.border = border_all
            if r_offset % 2 == 0:
                cell.fill = zebra_fill

    # =========================================================
    # 4. ملخص الأشخاص (People Balance Summary)
    # =========================================================
    ws_ps = wb.create_sheet("ملخص الأشخاص")
    style_sheet_rtl(ws_ps, freeze="A2")
    ws_ps.sheet_properties.tabColor = "9333EA"

    ps_headers = [
        "الشخص",
        "صافي الجنيه (نشط)",
        "صافي الدولار (نشط)",
        "صافي الريال (نشط)",
        "صافي الذهب جرام (نشط)",
        "صافي المكافئ بالجنيه (نشط)",
        "الحالة",
        "إجمالي الحركات المسجلة",
    ]
    for c_idx, h in enumerate(ps_headers, 1):
        ws_ps.cell(1, c_idx, h)
    apply_header_style(ws_ps, 1, len(ps_headers), bg_hex="7E22CE")

    unique_people = ["الحاج", "الحاجة", "أحمد", "حبيبة", "ندى", "محمد السيد", "خالي سليمان", "خالي رضا", "عمتي رضا", "علاء"]
    for idx, pname in enumerate(unique_people, 2):
        ws_ps.cell(idx, 1, pname).font = bold_font
        ws_ps.cell(idx, 2, f'=SUMIFS(\'حسابات الأشخاص\'!G:G, \'حسابات الأشخاص\'!C:C, A{idx}, \'حسابات الأشخاص\'!F:F, "EGP", \'حسابات الأشخاص\'!J:J, "نشط")').number_format = "#,##0.00"
        ws_ps.cell(idx, 3, f'=SUMIFS(\'حسابات الأشخاص\'!G:G, \'حسابات الأشخاص\'!C:C, A{idx}, \'حسابات الأشخاص\'!F:F, "USD", \'حسابات الأشخاص\'!J:J, "نشط")').number_format = "#,##0.00"
        ws_ps.cell(idx, 4, f'=SUMIFS(\'حسابات الأشخاص\'!G:G, \'حسابات الأشخاص\'!C:C, A{idx}, \'حسابات الأشخاص\'!F:F, "SAR", \'حسابات الأشخاص\'!J:J, "نشط")').number_format = "#,##0.00"
        ws_ps.cell(idx, 5, f'=SUMIFS(\'حسابات الأشخاص\'!G:G, \'حسابات الأشخاص\'!C:C, A{idx}, \'حسابات الأشخاص\'!F:F, "GOLD_24K", \'حسابات الأشخاص\'!J:J, "نشط")').number_format = "#,##0.00"
        ws_ps.cell(idx, 6, f'=SUMIFS(\'حسابات الأشخاص\'!I:I, \'حسابات الأشخاص\'!C:C, A{idx}, \'حسابات الأشخاص\'!J:J, "نشط")').number_format = "#,##0.00"
        ws_ps.cell(idx, 7, f'=IF(ABS(F{idx})<0.01, "خالص ✓", IF(F{idx}>0, "لي عنده", "له عندي"))').font = bold_font
        ws_ps.cell(idx, 8, f'=COUNTIF(\'حسابات الأشخاص\'!C:C, A{idx})').number_format = "#,##0"
        for cc in range(1, len(ps_headers) + 1):
            ws_ps.cell(idx, cc).border = border_all
            ws_ps.cell(idx, cc).alignment = Alignment(horizontal="center", vertical="center")
            if cc not in (1, 7):
                ws_ps.cell(idx, cc).font = body_font

    # Conditional formatting for الحالة
    ws_ps.conditional_formatting.add(
        "G2:G50",
        CellIsRule(operator="equal", formula=['"لي عنده"'], fill=PatternFill("solid", fgColor="DCFCE7"), font=Font(name="Cairo", bold=True, color="166534")),
    )
    ws_ps.conditional_formatting.add(
        "G2:G50",
        CellIsRule(operator="equal", formula=['"له عندي"'], fill=PatternFill("solid", fgColor="FEE2E2"), font=Font(name="Cairo", bold=True, color="991B1B")),
    )

    # =========================================================
    # 5. الأرصدة والعملات (FX & Gold Wallets Ledger)
    # =========================================================
    ws_fx = wb.create_sheet("الأرصدة والعملات")
    style_sheet_rtl(ws_fx, freeze="A2")
    ws_fx.sheet_properties.tabColor = "D97706"

    fx_headers = [
        "ID",
        "التاريخ",
        "نوع العملية",
        "العملة / الأصل",
        "المبلغ (+/-)",
        "سعر الصرف وقتها (EGP)",
        "المكافئ بالجنيه (EGP)",
        "مصدر السعر",
        "العملة المقابلة",
        "المبلغ المقابل",
        "الدورة",
        "الوصف والملاحظات",
    ]
    for c_idx, h in enumerate(fx_headers, 1):
        ws_fx.cell(1, c_idx, h)
    apply_header_style(ws_fx, 1, len(fx_headers), bg_hex="B45309")

    for r_offset, fx in enumerate(data["fx_ledger"], 2):
        dt_obj = datetime.datetime.strptime(fx["date"], "%Y-%m-%d").date()
        ws_fx.cell(r_offset, 1, fx["id"])
        c_dt = ws_fx.cell(r_offset, 2, dt_obj)
        c_dt.number_format = "yyyy-mm-dd"
        ws_fx.cell(r_offset, 3, fx["op"])
        ws_fx.cell(r_offset, 4, fx["currency"])
        ws_fx.cell(r_offset, 5, fx["amount"]).number_format = "#,##0.##"
        ws_fx.cell(r_offset, 6, fx["rate"]).number_format = "#,##0.####"
        ws_fx.cell(r_offset, 7, f'=IF(E{r_offset}="","",ROUND(E{r_offset}*F{r_offset},2))').number_format = "#,##0.00"
        ws_fx.cell(r_offset, 8, fx["rate_source"])
        ws_fx.cell(r_offset, 9, fx["counter_currency"])
        ws_fx.cell(r_offset, 10, fx["counter_amount"] if fx["counter_amount"] != "" else None)
        ws_fx.cell(r_offset, 11, fx["cycle"])
        ws_fx.cell(r_offset, 12, fx["notes"])
        for cc in range(1, len(fx_headers) + 1):
            cell = ws_fx.cell(r_offset, cc)
            cell.font = body_font
            cell.border = border_all
            if r_offset % 2 == 0:
                cell.fill = zebra_fill

    # =========================================================
    # 6. التصنيفات والقواعد (Learned Rules & Taxonomy)
    # =========================================================
    ws_rules = wb.create_sheet("التصنيفات والقواعد")
    style_sheet_rtl(ws_rules, freeze="A2")
    ws_rules.sheet_properties.tabColor = "059669"

    rule_headers = ["الكلمة المفتاحية", "التصنيف الموحد", "النوع الافتراضي", "العملة الافتراضية", "الشخص الافتراضي", "التكرار التاريخي"]
    for c_idx, h in enumerate(rule_headers, 1):
        ws_rules.cell(1, c_idx, h)
    apply_header_style(ws_rules, 1, len(rule_headers), bg_hex="047857")

    for r_offset, rule in enumerate(data["learned_rules"], 2):
        ws_rules.cell(r_offset, 1, rule["keyword"])
        ws_rules.cell(r_offset, 2, rule["category"])
        ws_rules.cell(r_offset, 3, rule["type"])
        ws_rules.cell(r_offset, 4, rule["currency"])
        ws_rules.cell(r_offset, 5, rule["person"])
        ws_rules.cell(r_offset, 6, rule["count"])
        for cc in range(1, len(rule_headers) + 1):
            cell = ws_rules.cell(r_offset, cc)
            cell.font = body_font
            cell.border = border_all

    # =========================================================
    # 7. سجل الأسعار (Internet FX Rate Cache)
    # =========================================================
    ws_rates = wb.create_sheet("سجل الأسعار")
    style_sheet_rtl(ws_rates, freeze="A2")
    ws_rates.sheet_properties.tabColor = "475569"

    rate_headers = ["العملة", "التاريخ", "السعر بالجنيه (EGP)", "المصدر"]
    for c_idx, h in enumerate(rate_headers, 1):
        ws_rates.cell(1, c_idx, h)
    apply_header_style(ws_rates, 1, len(rate_headers), bg_hex="334155")

    for r_offset, (k, v) in enumerate(sorted(data["cache"].items()), 2):
        cur, dt_s = k.split("|", 1)
        ws_rates.cell(r_offset, 1, cur)
        ws_rates.cell(r_offset, 2, dt_s)
        ws_rates.cell(r_offset, 3, float(v["rate"])).number_format = "#,##0.####"
        ws_rates.cell(r_offset, 4, v["source"])
        for cc in range(1, 5):
            ws_rates.cell(r_offset, cc).font = body_font
            ws_rates.cell(r_offset, cc).border = border_all

    # =========================================================
    # 8. أرشيف الأجنبي (Verbatim archive of old الأجنبي notes)
    # =========================================================
    ws_arch = wb.create_sheet("أرشيف الأجنبي")
    style_sheet_rtl(ws_arch, freeze="A2")
    ws_arch.sheet_properties.tabColor = "64748B"

    arch_headers = [
        "التاريخ",
        "المبلغ المستلم / المصروف",
        "التصنيف / المصدر",
        "باقي الشغل (مستحقات مؤشرات المتبقية)",
        "الرصيد الأجنبي والذهب الفعلي (وما صُرف منها)",
    ]
    for c_idx, h in enumerate(arch_headers, 1):
        ws_arch.cell(1, c_idx, h)
    apply_header_style(ws_arch, 1, len(arch_headers), bg_hex="1E3A5F")

    mint_fill = PatternFill("solid", fgColor="ECFDF5")
    mint_font = Font(name="Cairo", size=10, bold=True, color="065F46")
    total_arch = len(data["foreign_archive"])
    for r_offset, row in enumerate(data["foreign_archive"], 2):
        is_last_arch = (r_offset - 1) == total_arch
        for c_idx, val in enumerate(row, 1):
            cell = ws_arch.cell(r_offset, c_idx, val)
            cell.font = mint_font if is_last_arch else body_font
            cell.border = border_all
            if is_last_arch:
                cell.fill = mint_fill
            elif r_offset % 2 == 1:
                cell.fill = zebra_fill
            if c_idx == 2 and isinstance(val, (int, float)):
                cell.number_format = "#,##0.##"
            cell.alignment = Alignment(
                wrap_text=True,
                vertical="top",
                horizontal="center" if c_idx in (1, 2) else "right",
            )
        line_est = max(
            1,
            *(len(str(row[col_i] or "").splitlines()) or [1] for col_i in (2, 3, 4)),
            *(max(1, len(str(row[col_i] or "")) // w_div) for col_i, w_div in ((2, 18), (3, 42), (4, 52))),
        )
        ws_arch.row_dimensions[r_offset].height = min(360, max(24, line_est * 18 + 8))

    # Auto-fit generous column widths across all sheets
    col_widths = {
        "لوحة التحكم": {1: 24, 2: 20, 3: 24, 4: 22, 5: 22, 6: 18, 7: 22, 8: 18, 9: 16},
        "المعاملات": {1: 11, 2: 13, 3: 13, 4: 34, 5: 20, 6: 14, 7: 12, 8: 16, 9: 16, 10: 26, 11: 14, 12: 11, 13: 9, 14: 36},
        "حسابات الأشخاص": {1: 11, 2: 13, 3: 14, 4: 28, 5: 14, 6: 11, 7: 18, 8: 16, 9: 18, 10: 24, 11: 38},
        "ملخص الأشخاص": {1: 16, 2: 18, 3: 18, 4: 18, 5: 18, 6: 22, 7: 16, 8: 18},
        "الأرصدة والعملات": {1: 11, 2: 13, 3: 18, 4: 14, 5: 14, 6: 16, 7: 18, 8: 26, 9: 14, 10: 14, 11: 22, 12: 40},
        "التصنيفات والقواعد": {1: 32, 2: 22, 3: 16, 4: 15, 5: 15, 6: 14},
        "سجل الأسعار": {1: 14, 2: 14, 3: 18, 4: 34},
        "أرشيف الأجنبي": {1: 14, 2: 18, 3: 24, 4: 54, 5: 66},
    }
    for sname, widths in col_widths.items():
        ws = wb[sname]
        for col_idx, w in widths.items():
            ws.column_dimensions[get_column_letter(col_idx)].width = w

    # Remove initial empty sheet
    wb.remove(default_ws)
    wb.save(OUT_XLSX)


def main() -> None:
    print("Starting migration from:", SOURCE_XLSX)
    data = migrate_all()
    build_workbook(data)
    txs = data["transactions"]
    egp_out = sum(t["egp_value"] for t in txs if t["type"] == "مصروف" and t["currency"] == "EGP")
    egp_in = sum(t["egp_value"] for t in txs if t["type"] == "إيراد" and t["currency"] == "EGP")
    all_out_egp = sum(t["egp_value"] for t in txs if t["type"] == "مصروف")
    all_in_egp = sum(t["egp_value"] for t in txs if t["type"] == "إيراد")

    # Audit people active balance for الحاج and أحمد
    hajj_active = sum(
        p["signed_effect"]
        for p in data["people_ledger"]
        if p["person"] == "الحاج" and p["cycle"] == "نشط"
    )
    ahmed_active = sum(
        p["signed_effect"]
        for p in data["people_ledger"]
        if p["person"] == "أحمد" and p["cycle"] == "نشط"
    )
    # Audit active FX/Gold wallets
    wallets = defaultdict(float)
    for fx in data["fx_ledger"]:
        if fx["cycle"] == "نشط (بعد 2026-08-23)":
            wallets[fx["currency"]] += fx["amount"]

    print(f"Saved workbook: {OUT_XLSX}")
    print(f"Transactions migrated: {len(txs)}")
    print(f"  EGP-only expenses: {egp_out:,.2f} | EGP-only income: {egp_in:,.2f}")
    print(f"  All-currency expenses (EGP eq): {all_out_egp:,.2f} | All-currency income (EGP eq): {all_in_egp:,.2f}")
    print(f"  Remaining 'أخرى' count: {sum(1 for t in txs if t['category'] == 'أخرى')}")
    print(f"People ledger rows: {len(data['people_ledger'])} | Active الحاج net: {hajj_active:,.2f} EGP | Active أحمد net: {ahmed_active:,.2f} EGP")
    print(f"FX/Gold ledger rows: {len(data['fx_ledger'])} | Active wallets: {dict(wallets)}")
    print(f"Learned rules exported: {len(data['learned_rules'])}")


if __name__ == "__main__":
    main()
