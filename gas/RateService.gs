/**
 * RateService.gs
 * خدمة البحث التلقائي في الإنترنت عن أسعار الصرف والذهب (اللحظية والتاريخية)
 * ومقابل كل عملة بالجنيه المصري (EGP) في أي تاريخ محدد.
 */

const TROY_OUNCE_GRAMS = 31.1034768;

/**
 * إرجاع تاريخ اليوم بتوقيت القاهرة بصيغة YYYY-MM-DD
 */
function getTodayCairoStr_() {
  return Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd');
}

/**
 * تنسيق أي تاريخ إلى YYYY-MM-DD
 */
function normalizeDateStr_(dateInput) {
  if (!dateInput) return getTodayCairoStr_();
  if (dateInput instanceof Date) {
    return Utilities.formatDate(dateInput, 'Africa/Cairo', 'yyyy-MM-dd');
  }
  const s = String(dateInput).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, 'Africa/Cairo', 'yyyy-MM-dd');
  }
  return getTodayCairoStr_();
}

/**
 * طرح عدد أيام من تاريخ YYYY-MM-DD
 */
function shiftDateStr_(dateStr, deltaDays) {
  const parts = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * جلب سعر عملة أو ذهب مقابل الجنيه المصري في تاريخ محدد من الإنترنت
 * @param {string} currency - EGP | USD | SAR | EUR | GOLD_24K | GOLD_21K
 * @param {string} dateStr - YYYY-MM-DD
 * @return {Object} { ok, currency, dateRequested, dateUsed, rate, source }
 */
function getRateForDate(currency, dateStr) {
  const cur = String(currency || 'EGP').toUpperCase().trim();
  const reqDate = normalizeDateStr_(dateStr);

  if (cur === 'EGP') {
    return {
      ok: true,
      currency: 'EGP',
      dateRequested: reqDate,
      dateUsed: reqDate,
      rate: 1,
      source: 'ثابت (EGP)'
    };
  }

  const today = getTodayCairoStr_();
  const isTodayOrFuture = reqDate >= today;
  const effectiveDate = isTodayOrFuture ? today : reqDate;

  // 1) Check Script Cache
  const cache = CacheService.getScriptCache();
  const cacheKey = `FX_${cur}_${effectiveDate}`;
  const cachedJson = cache.get(cacheKey);
  if (cachedJson) {
    try {
      return JSON.parse(cachedJson);
    } catch (e) {}
  }

  // 2) Check "سجل الأسعار" sheet tab for historical dates
  if (!isTodayOrFuture) {
    const sheetHit = lookupRateInSheet_(cur, effectiveDate);
    if (sheetHit) {
      cache.put(cacheKey, JSON.stringify(sheetHit), 21600);
      return sheetHit;
    }
  }

  // 3) Live or Historical Lookup via Internet (fawazahmed0/currency-api)
  let result = null;
  if (isTodayOrFuture || effectiveDate >= '2024-03-02') {
    result = fetchFromCurrencyApi_(cur, effectiveDate, isTodayOrFuture);
  }

  // 4) Fallback via Yahoo Finance Chart API (covers 2023 and CDN downtime)
  if (!result) {
    result = fetchFromYahooFinance_(cur, effectiveDate);
  }

  // 5) Fallback live via open.er-api.com (for fiat currencies)
  if (!result && cur !== 'GOLD_24K' && cur !== 'GOLD_21K') {
    result = fetchFromOpenErApi_(cur, effectiveDate);
  }

  if (result && result.ok) {
    const ttl = isTodayOrFuture ? 1800 : 21600;
    cache.put(cacheKey, JSON.stringify(result), ttl);
    if (!isTodayOrFuture) {
      saveRateToSheet_(cur, effectiveDate, result.rate, result.source);
    }
    return result;
  }

  const fallbackDefaults = {
    USD: 54.0,
    SAR: 14.4,
    EUR: 57.0,
    GOLD_24K: 6450.0,
    GOLD_21K: 5643.75
  };
  return {
    ok: false,
    currency: cur,
    dateRequested: reqDate,
    dateUsed: effectiveDate,
    rate: fallbackDefaults[cur] || 1,
    source: 'تقديري (تعذر الاتصال بالإنترنت)'
  };
}

/**
 * جلب كافة الأسعار اللحظية اليوم دفعة واحدة لعرض المحافظ في الداشبورد (مع كاش لمدة 30 دقيقة للسرعة)
 */
function getLivePortfolioRates(forceRefresh) {
  const today = getTodayCairoStr_();
  const cache = CacheService.getScriptCache();
  const cacheKey = `LIVE_PORTFOLIO_RATES_${today}`;

  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {}
    }
  }

  const currencies = ['USD', 'SAR', 'EUR', 'GOLD_24K', 'GOLD_21K'];
  const out = { EGP: { rate: 1, source: 'ثابت', dateUsed: today } };

  // Try single batch fetch from currency-api@latest first
  const batch = fetchCurrencyApiSnapshot_('latest');
  if (batch) {
    currencies.forEach((cur) => {
      const r = computeRateFromXauMap_(batch.xau, cur);
      if (r) {
        out[cur] = {
          rate: r,
          source: `مباشر (${batch.date || today} - CurrencyAPI)`,
          dateUsed: batch.date || today
        };
      }
    });
  }

  // Fill any missing individually
  currencies.forEach((cur) => {
    if (!out[cur]) {
      out[cur] = getRateForDate(cur, today);
    }
  });

  try {
    cache.put(cacheKey, JSON.stringify(out), 1800);
  } catch (e) {}
  return out;
}

function fetchFromCurrencyApi_(cur, dateStr, isLatest) {
  const probes = isLatest
    ? ['latest']
    : [0, -1, -2, -3].map((d) => shiftDateStr_(dateStr, d));

  for (let i = 0; i < probes.length; i++) {
    const tag = probes[i];
    const snap = fetchCurrencyApiSnapshot_(tag);
    if (snap && snap.xau) {
      const rate = computeRateFromXauMap_(snap.xau, cur);
      if (rate) {
        const usedDate = snap.date || (tag === 'latest' ? dateStr : tag);
        return {
          ok: true,
          currency: cur,
          dateRequested: dateStr,
          dateUsed: usedDate,
          rate: rate,
          source: isLatest
            ? `سعر اليوم من الإنترنت (${usedDate})`
            : `سعر تاريخي من الإنترنت (${usedDate})`
        };
      }
    }
  }
  return null;
}

function fetchCurrencyApiSnapshot_(tag) {
  const urls = [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${tag}/v1/currencies/xau.min.json`,
    `https://${tag}.currency-api.pages.dev/v1/currencies/xau.min.json`
  ];
  for (let i = 0; i < urls.length; i++) {
    try {
      const res = UrlFetchApp.fetch(urls[i], {
        muteHttpExceptions: true,
        followRedirects: true
      });
      if (res.getResponseCode() === 200) {
        const json = JSON.parse(res.getContentText());
        if (json && json.xau && json.xau.egp) {
          return json;
        }
      }
    } catch (e) {}
  }
  return null;
}

function computeRateFromXauMap_(xauMap, cur) {
  if (!xauMap || !xauMap.egp) return null;
  const egpPerXau = Number(xauMap.egp);
  if (!egpPerXau || isNaN(egpPerXau)) return null;

  if (cur === 'GOLD_24K') {
    return Math.round((egpPerXau / TROY_OUNCE_GRAMS) * 100) / 100;
  }
  if (cur === 'GOLD_21K') {
    return Math.round((egpPerXau / TROY_OUNCE_GRAMS) * (21 / 24) * 100) / 100;
  }
  const key = cur.toLowerCase();
  if (xauMap[key]) {
    return Math.round((egpPerXau / Number(xauMap[key])) * 10000) / 10000;
  }
  return null;
}

function fetchFromYahooFinance_(cur, dateStr) {
  try {
    const parts = dateStr.split('-').map(Number);
    const targetSec = Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 1000);
    const p1 = targetSec - 7 * 86400;
    const p2 = targetSec + 2 * 86400;

    const getClose = (sym) => {
      const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?period1=${p1}&period2=${p2}&interval=1d`;
      const res = UrlFetchApp.fetch(url, {
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (res.getResponseCode() !== 200) return null;
      const data = JSON.parse(res.getContentText());
      const closes = data?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || [];
      for (let idx = closes.length - 1; idx >= 0; idx--) {
        if (closes[idx] !== null && closes[idx] !== undefined) {
          return Number(closes[idx]);
        }
      }
      return null;
    };

    const usdEgp = getClose('EGP=X');
    if (!usdEgp) return null;

    let rate = null;
    if (cur === 'USD') {
      rate = Math.round(usdEgp * 10000) / 10000;
    } else if (cur === 'SAR') {
      const usdSar = getClose('SAR=X') || 3.75;
      rate = Math.round((usdEgp / usdSar) * 10000) / 10000;
    } else if (cur === 'EUR') {
      const usdEur = getClose('EUR=X') || 0.92;
      rate = Math.round((usdEgp / usdEur) * 10000) / 10000;
    } else if (cur === 'GOLD_24K' || cur === 'GOLD_21K') {
      const xauUsd = getClose('GC=F');
      if (!xauUsd) return null;
      const g24 = (xauUsd * usdEgp) / TROY_OUNCE_GRAMS;
      rate = Math.round((cur === 'GOLD_24K' ? g24 : g24 * (21 / 24)) * 100) / 100;
    }

    if (rate) {
      return {
        ok: true,
        currency: cur,
        dateRequested: dateStr,
        dateUsed: dateStr,
        rate: rate,
        source: `بحث تاريخي (${dateStr} - Yahoo)`
      };
    }
  } catch (e) {}
  return null;
}

function fetchFromOpenErApi_(cur, dateStr) {
  try {
    const res = UrlFetchApp.fetch(`https://open.er-api.com/v6/latest/${cur}`, {
      muteHttpExceptions: true
    });
    if (res.getResponseCode() === 200) {
      const data = JSON.parse(res.getContentText());
      const egp = data?.rates?.EGP;
      if (egp) {
        return {
          ok: true,
          currency: cur,
          dateRequested: dateStr,
          dateUsed: getTodayCairoStr_(),
          rate: Math.round(Number(egp) * 10000) / 10000,
          source: 'سعر اليوم (Open Exchange Rates)'
        };
      }
    }
  } catch (e) {}
  return null;
}

function lookupRateInSheet_(cur, dateStr) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return null;
    const sheet = ss.getSheetByName(SHEET_NAMES.RATES);
    if (!sheet || sheet.getLastRow() < 2) return null;
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
    for (let i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i][0]).trim() === cur && normalizeDateStr_(rows[i][1]) === dateStr) {
        return {
          ok: true,
          currency: cur,
          dateRequested: dateStr,
          dateUsed: dateStr,
          rate: Number(rows[i][2]),
          source: String(rows[i][3] || 'سجل الأسعار')
        };
      }
    }
  } catch (e) {}
  return null;
}

function saveRateToSheet_(cur, dateStr, rate, source) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) return;
    const sheet = ss.getSheetByName(SHEET_NAMES.RATES);
    if (!sheet) return;
    const existing = lookupRateInSheet_(cur, dateStr);
    if (!existing) {
      sheet.appendRow([cur, dateStr, rate, source]);
    }
  } catch (e) {}
}

// =====================================================================
// أسعار الصرف اللحظية في البنوك المصرية (الأهلي المصري، بنك مصر، الإسكندرية) + المتوسط
// =====================================================================

function parseBankLiveCurrencyHtml_(html) {
  const TARGET_BANKS = [
    { key: 'nbe', slug: 'national-bank-of-egypt', name: 'البنك الأهلي المصري', order: 1 },
    { key: 'bm', slug: 'banque-misr', name: 'بنك مصر', order: 2 },
    { key: 'alex', slug: 'alexbank', name: 'بنك الإسكندرية', order: 3 }
  ];

  const byKey = {};
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;

  while ((trMatch = trRegex.exec(String(html || ''))) !== null) {
    const tr = trMatch[1];
    const low = tr.toLowerCase();

    let target = null;
    for (let i = 0; i < TARGET_BANKS.length; i++) {
      if (low.indexOf(TARGET_BANKS[i].slug) >= 0) {
        target = TARGET_BANKS[i];
        break;
      }
    }
    if (!target || byKey[target.key]) continue;

    const nums = [];
    const rateRegex = /<span[^>]*class="[^"]*bankRate[^"]*"[^>]*>\s*([\d.]+)\s*<\/span>/gi;
    let rm;
    while ((rm = rateRegex.exec(tr)) !== null) {
      const n = Number(rm[1]);
      if (n > 0 && !isNaN(n)) nums.push(n);
    }

    if (nums.length < 2) {
      nums.length = 0;
      const orderRegex = /data-order=["']([\d.]+)["']/gi;
      let om;
      while ((om = orderRegex.exec(tr)) !== null) {
        const n = Number(om[1]);
        if (n > 0 && !isNaN(n)) nums.push(n);
      }
    }

    if (nums.length >= 2) {
      const statusM = tr.match(/<\/i>\s*([^<]{1,24})\s*<\/span>/i);
      byKey[target.key] = {
        key: target.key,
        name: target.name,
        buy: nums[0],
        sell: nums[1],
        status: statusM ? statusM[1].trim() : 'مباشر'
      };
    }
  }

  return TARGET_BANKS
    .map((b) => byKey[b.key])
    .filter(Boolean);
}

function computeBankAverage_(banks) {
  if (!banks || banks.length === 0) return null;
  let sumBuy = 0;
  let sumSell = 0;
  for (let i = 0; i < banks.length; i++) {
    sumBuy += Number(banks[i].buy) || 0;
    sumSell += Number(banks[i].sell) || 0;
  }
  const n = banks.length;
  return {
    buy: Math.round((sumBuy / n) * 10000) / 10000,
    sell: Math.round((sumSell / n) * 10000) / 10000,
    count: n
  };
}

function getEgyptianBankRates(forceRefresh) {
  const today = getTodayCairoStr_();
  const cache = CacheService.getScriptCache();
  const cacheKey = `EG_BANK_RATES_V2_${today}`;

  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {}
    }
  }

  const urls = {
    usd: 'https://banklive.net/en/exchange-rate-USD-to-EGP-today',
    sar: 'https://banklive.net/en/exchange-rate-SAR-to-EGP-today',
    eur: 'https://banklive.net/en/exchange-rate-EUR-to-EGP-today'
  };
  const curKeys = Object.keys(urls);
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    Accept: 'text/html,*/*'
  };

  const htmlByCur = {};
  try {
    const resps = UrlFetchApp.fetchAll(
      curKeys.map((k) => ({ url: urls[k], muteHttpExceptions: true, headers: headers }))
    );
    curKeys.forEach((k, idx) => {
      if (resps[idx] && resps[idx].getResponseCode() === 200) {
        htmlByCur[k] = resps[idx].getContentText();
      }
    });
  } catch (e) {
    curKeys.forEach((k) => {
      try {
        const r = UrlFetchApp.fetch(urls[k], { muteHttpExceptions: true, headers: headers });
        if (r.getResponseCode() === 200) htmlByCur[k] = r.getContentText();
      } catch (err) {}
    });
  }

  const usdBanks = parseBankLiveCurrencyHtml_(htmlByCur.usd || '');
  const sarBanks = parseBankLiveCurrencyHtml_(htmlByCur.sar || '');
  const eurBanks = parseBankLiveCurrencyHtml_(htmlByCur.eur || '');
  const ok = usdBanks.length > 0 || sarBanks.length > 0 || eurBanks.length > 0;

  let updatedAt = today;
  try {
    updatedAt = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm');
  } catch (e) {}

  const out = {
    ok: ok,
    source: 'BankLive (الأهلي ومصر والإسكندرية)',
    updatedAt: updatedAt,
    usd: {
      banks: usdBanks,
      average: computeBankAverage_(usdBanks)
    },
    sar: {
      banks: sarBanks,
      average: computeBankAverage_(sarBanks)
    },
    eur: {
      banks: eurBanks,
      average: computeBankAverage_(eurBanks)
    }
  };

  if (ok) {
    try {
      cache.put(cacheKey, JSON.stringify(out), 1800);
    } catch (e) {}
  }
  return out;
}
