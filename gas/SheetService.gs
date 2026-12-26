/**
 * SheetService.gs
 * إدارة القراءة والكتابة والترحيل المتبادل بين كافة أوراق جوجل شيت:
 * (المعاملات، حسابات الأشخاص، ملخص الأشخاص، الأرصدة والعملات، التصنيفات والقواعد، سجل الأسعار).
 */

function getTargetSpreadsheet_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const savedId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (savedId) return SpreadsheetApp.openById(savedId);
  if (typeof DEFAULT_SPREADSHEET_ID !== 'undefined' && DEFAULT_SPREADSHEET_ID) {
    return SpreadsheetApp.openById(DEFAULT_SPREADSHEET_ID);
  }
  throw new Error('لم يتم ربط السكربت بملف Google Sheet بعد. افتح السكربت من داخل الشيت أو حدد SPREADSHEET_ID.');
}

function loadLearnedRulesSafe_() {
  try {
    const cache = CacheService.getScriptCache();
    const cached = cache.get('LEARNED_RULES_V1');
    if (cached) {
      return JSON.parse(cached);
    }
    const ss = getTargetSpreadsheet_();
    const sh = ss.getSheetByName(SHEET_NAMES.RULES);
    if (!sh || sh.getLastRow() < 2) return [];
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
    const rules = vals
      .filter((r) => r[0] && r[1])
      .map((r) => ({
        keyword: String(r[0]).trim(),
        category: String(r[1]).trim(),
        type: String(r[2] || 'مصروف').trim(),
        currency: String(r[3] || 'EGP').trim(),
        person: String(r[4] || '').trim(),
        count: Number(r[5] || 1)
      }));
    try { cache.put('LEARNED_RULES_V1', JSON.stringify(rules.slice(0, 260)), 600); } catch (e) {}
    return rules;
  } catch (e) {
    return [];
  }
}

function getNextIdNumber_(sheet, prefix) {
  if (!sheet || sheet.getLastRow() < 2) return 1;
  const ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  let maxNum = 0;
  for (let i = 0; i < ids.length; i++) {
    const s = String(ids[i][0] || '');
    const m = s.match(/(\d+)$/);
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return maxNum + 1;
}

function padId_(prefix, num) {
  return `${prefix}-${String(num).padStart(4, '0')}`;
}

function resolveTxRateAndSource_(raw, currency, dateStr) {
  let rate = Number(raw.rate) || 0;
  let rateSource = String(raw.rateSource || '').trim();
  if (currency === 'EGP') {
    return { rate: 1, rateSource: 'ثابت (EGP)' };
  }
  if (!rate || rate <= 0) {
    const fetched = getRateForDate(currency, dateStr);
    return { rate: fetched.rate, rateSource: fetched.source };
  }
  return { rate: rate, rateSource: rateSource || 'معدل من المستخدم' };
}

function writeTxRowAt_(shTx, rowIdx, txId, d) {
  shTx.getRange(rowIdx, 1, 1, 14).setValues([[
    txId,
    d.dateStr,
    d.txType,
    d.itemTitle,
    d.category,
    d.amount,
    d.currency,
    d.rate,
    `=IF(F${rowIdx}="","",ROUND(F${rowIdx}*H${rowIdx},2))`,
    d.rateSource,
    d.person,
    `=IF(B${rowIdx}="","",TEXT(B${rowIdx},"yyyy-mm"))`,
    `=IF(B${rowIdx}="","",YEAR(B${rowIdx}))`,
    d.notes
  ]]);
  shTx.getRange(rowIdx, 2).setNumberFormat('yyyy-mm-dd');
  shTx.getRange(rowIdx, 6).setNumberFormat('#,##0.##');
  shTx.getRange(rowIdx, 8).setNumberFormat('#,##0.####');
  shTx.getRange(rowIdx, 9).setNumberFormat('#,##0.00');
}

function writePeopleRowAt_(shPpl, rowIdx, pId, d) {
  shPpl.getRange(rowIdx, 1, 1, 11).setValues([[
    pId,
    d.dateStr,
    d.person,
    d.direction,
    d.amount,
    d.currency,
    `=IF(E${rowIdx}="","",IF(LEFT(D${rowIdx},2)="لي",E${rowIdx},-E${rowIdx}))`,
    d.rate,
    `=IF(G${rowIdx}="","",ROUND(G${rowIdx}*H${rowIdx},2))`,
    'نشط',
    d.itemTitle + (d.notes ? ` | ${d.notes}` : '')
  ]]);
  shPpl.getRange(rowIdx, 2).setNumberFormat('yyyy-mm-dd');
  shPpl.getRange(rowIdx, 5).setNumberFormat('#,##0.##');
  shPpl.getRange(rowIdx, 7).setNumberFormat('#,##0.##');
  shPpl.getRange(rowIdx, 8).setNumberFormat('#,##0.####');
  shPpl.getRange(rowIdx, 9).setNumberFormat('#,##0.00');
}

function computeFxRowMeta_(txType, currency, amount, rate, raw) {
  let fxOp = 'حركة عملة';
  let signedAmt = amount;
  if (txType === 'مصروف') {
    fxOp = 'مصروف أجنبي';
    signedAmt = -amount;
  } else if (txType === 'إيراد') {
    fxOp = 'دخل أجنبي';
    signedAmt = amount;
  } else if (txType === 'تغيير عملة') {
    fxOp = 'تغيير عملة (فك)';
    signedAmt = -amount;
  } else if (txType === 'ذهب واستثمار') {
    fxOp = 'شراء ذهب';
    signedAmt = amount;
  } else if (txType === 'أشخاص') {
    const isOwedToMe = raw.personDirection === PERSON_DIRECTIONS.OWED_TO_ME;
    fxOp = isOwedToMe ? 'تسليم لشخص' : 'استلام من شخص';
    signedAmt = isOwedToMe ? -amount : amount;
  }
  const isSwapOrGold = txType === 'تغيير عملة' || txType === 'ذهب واستثمار';
  return {
    fxOp: fxOp,
    signedAmt: signedAmt,
    counterCur: raw.counterCurrency || (isSwapOrGold ? 'EGP' : ''),
    counterAmt: raw.counterAmount || (isSwapOrGold ? Math.round(amount * rate * 100) / 100 : '')
  };
}

function writeFxRowAt_(shFx, rowIdx, fxId, d, cycleLabel) {
  shFx.getRange(rowIdx, 1, 1, 12).setValues([[
    fxId,
    d.dateStr,
    d.fxOp,
    d.currency,
    d.signedAmt,
    d.rate,
    `=IF(E${rowIdx}="","",ROUND(E${rowIdx}*F${rowIdx},2))`,
    d.rateSource,
    d.counterCur,
    d.counterAmt,
    cycleLabel || 'نشط (بعد 2026-08-23)',
    d.itemTitle + (d.notes ? ` | ${d.notes}` : '')
  ]]);
  shFx.getRange(rowIdx, 2).setNumberFormat('yyyy-mm-dd');
  shFx.getRange(rowIdx, 5).setNumberFormat('#,##0.##');
  shFx.getRange(rowIdx, 6).setNumberFormat('#,##0.####');
  shFx.getRange(rowIdx, 7).setNumberFormat('#,##0.00');
}

function normalizeIncomingTxItem_(raw) {
  const dateStr = normalizeDateStr_(raw.date);
  const txType = TX_TYPES.indexOf(raw.type) >= 0 ? raw.type : 'مصروف';
  const itemTitle = String(raw.item || '').trim() || 'بند غير محدد';
  const category = UNIFIED_CATEGORIES.indexOf(raw.category) >= 0 ? raw.category : 'أخرى';
  const amount = Math.abs(Number(raw.amount) || 0);
  const currency = CURRENCY_META[raw.currency] ? raw.currency : 'EGP';
  const person = String(raw.person || '').trim();
  const notes = String(raw.notes || '').trim();
  const resolved = resolveTxRateAndSource_(raw, currency, dateStr);
  return {
    dateStr: dateStr,
    txType: txType,
    itemTitle: itemTitle,
    category: category,
    amount: amount,
    currency: currency,
    person: person,
    notes: notes,
    rate: resolved.rate,
    rateSource: resolved.rateSource,
    direction: raw.personDirection === PERSON_DIRECTIONS.OWED_TO_ME ? PERSON_DIRECTIONS.OWED_TO_ME : PERSON_DIRECTIONS.I_OWE,
    linkToPersonDebt: Boolean(raw.linkToPersonDebt)
  };
}

/**
 * حفظ مجموعة معاملات بعد مراجعتها وتعديلها من المستخدم
 * @param {Array<Object>} items
 */
function saveApprovedTransactions(items, vaultPin) {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: 'لا توجد بنود للحفظ.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getTargetSpreadsheet_();
    const shTx = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
    const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
    const shPplSum = ss.getSheetByName(SHEET_NAMES.PEOPLE_SUMMARY);
    const shFx = ss.getSheetByName(SHEET_NAMES.WALLETS);
    const shRules = ss.getSheetByName(SHEET_NAMES.RULES);

    if (!shTx) {
      return { ok: false, error: 'ورقة "المعاملات" غير موجودة في الشيت.' };
    }

    let nextTxNum = getNextIdNumber_(shTx, 'TX');
    let nextPNum = getNextIdNumber_(shPpl, 'P');
    let nextFxNum = getNextIdNumber_(shFx, 'FX');

    const savedIds = [];

    items.forEach((raw) => {
      const d = normalizeIncomingTxItem_(raw);
      const txId = padId_('TX', nextTxNum++);
      const newRowIdx = shTx.getLastRow() + 1;
      writeTxRowAt_(shTx, newRowIdx, txId, d);
      savedIds.push(txId);

      // 2) Cross-post to حسابات الأشخاص if applicable
      if (shPpl && d.person && (d.txType === 'أشخاص' || d.linkToPersonDebt)) {
        const pId = padId_('P', nextPNum++);
        const pRow = shPpl.getLastRow() + 1;
        writePeopleRowAt_(shPpl, pRow, pId, d);
        ensurePersonInSummarySheet_(shPplSum, d.person);
        ensurePersonInDirectory_(ss, d.person, '');
      }

      // 3) Cross-post to الأرصدة والعملات for Foreign Currency / Exchange / Gold
      if (shFx && (d.currency !== 'EGP' || d.txType === 'تغيير عملة' || d.txType === 'ذهب واستثمار')) {
        const fxMeta = computeFxRowMeta_(d.txType, d.currency, d.amount, d.rate, raw);
        const fxId = padId_('FX', nextFxNum++);
        const fxRow = shFx.getLastRow() + 1;
        writeFxRowAt_(shFx, fxRow, fxId, Object.assign({}, d, fxMeta), 'نشط (بعد 2026-08-23)');
      }

      // 4) Auto-learn new keyword -> category rule if requested
      if (shRules && raw.rememberRule && d.itemTitle && d.category !== 'أخرى') {
        upsertLearnedRule_(shRules, d.itemTitle, d.category, d.txType, d.currency, d.person);
      }
    });

    SpreadsheetApp.flush();
    invalidateAppCache_();
    return {
      ok: true,
      savedCount: savedIds.length,
      savedIds: savedIds,
      message: `تم حفظ ${savedIds.length} معاملة بنجاح في الشيت.`,
      freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin))
    };
  } finally {
    lock.releaseLock();
  }
}

function ensurePersonInSummarySheet_(shSummary, personName) {
  if (!shSummary || !personName) return;
  const lastRow = shSummary.getLastRow();
  if (lastRow >= 2) {
    const names = shSummary.getRange(2, 1, lastRow - 1, 1).getValues().map((r) => String(r[0]).trim());
    if (names.indexOf(personName) >= 0) return;
  }
  const r = lastRow + 1;
  shSummary.getRange(r, 1, 1, 8).setValues([[
    personName,
    `=SUMIFS('حسابات الأشخاص'!G:G,'حسابات الأشخاص'!C:C,A${r},'حسابات الأشخاص'!F:F,"EGP",'حسابات الأشخاص'!J:J,"نشط")`,
    `=SUMIFS('حسابات الأشخاص'!G:G,'حسابات الأشخاص'!C:C,A${r},'حسابات الأشخاص'!F:F,"USD",'حسابات الأشخاص'!J:J,"نشط")`,
    `=SUMIFS('حسابات الأشخاص'!G:G,'حسابات الأشخاص'!C:C,A${r},'حسابات الأشخاص'!F:F,"SAR",'حسابات الأشخاص'!J:J,"نشط")`,
    `=SUMIFS('حسابات الأشخاص'!G:G,'حسابات الأشخاص'!C:C,A${r},'حسابات الأشخاص'!F:F,"GOLD_24K",'حسابات الأشخاص'!J:J,"نشط")`,
    `=SUMIFS('حسابات الأشخاص'!I:I,'حسابات الأشخاص'!C:C,A${r},'حسابات الأشخاص'!J:J,"نشط")`,
    `=IF(ABS(F${r})<0.01,"خالص ✓",IF(F${r}>0,"لي عنده","له عندي"))`,
    `=COUNTIF('حسابات الأشخاص'!C:C,A${r})`
  ]]);
}

function upsertLearnedRule_(shRules, keyword, category, type, currency, person) {
  const cleanKw = String(keyword || '').trim();
  if (!cleanKw) return;
  const lastRow = shRules.getLastRow();
  if (lastRow >= 2) {
    const rows = shRules.getRange(2, 1, lastRow - 1, 6).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === cleanKw) {
        shRules.getRange(i + 2, 2, 1, 5).setValues([[
          category,
          type,
          currency,
          person,
          Number(rows[i][5] || 1) + 1
        ]]);
        return;
      }
    }
  }
  shRules.insertRowBefore(2);
  shRules.getRange(2, 1, 1, 6).setValues([[cleanKw, category, type, currency, person, 1]]);
}

/**
 * ترحيل سجل حساب "أحمد" من خلايا I4:J8 في الشيت القديم (صافي 26,500 جنيه له عندي) مرة واحدة بأمان
 */
function ensureAhmedLedgerMigrated_(ss) {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('AHMED_I4_J8_MIGRATED_V1') === '1') return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    if (props.getProperty('AHMED_I4_J8_MIGRATED_V1') === '1') return;
    const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
    const shPplSum = ss.getSheetByName(SHEET_NAMES.PEOPLE_SUMMARY);
    if (!shPpl) return;

    const lastRow = shPpl.getLastRow();
    if (lastRow >= 2) {
      const existing = shPpl.getRange(2, 1, lastRow - 1, 11).getValues();
      const alreadyHasAhmed = existing.some((r) => String(r[2]).trim() === 'أحمد' && String(r[10]).indexOf('I4:J8') >= 0);
      if (alreadyHasAhmed) {
        props.setProperty('AHMED_I4_J8_MIGRATED_V1', '1');
        return;
      }
    }

    let nextPNum = getNextIdNumber_(shPpl, 'P');
    const ahmedRows = [
      ['2023-07-10', 'أحمد', PERSON_DIRECTIONS.I_OWE, 34853, 'EGP', 1, 'نشط', 'أحمد له (فلوس أحمد صرفت منها وجبت دهب - I4:J8)'],
      ['2023-07-10', 'أحمد', PERSON_DIRECTIONS.OWED_TO_ME, 5000, 'EGP', 1, 'نشط', 'تحويل ساعتها لأحمد (I4:J8)'],
      ['2023-07-10', 'أحمد', PERSON_DIRECTIONS.OWED_TO_ME, 853, 'EGP', 1, 'نشط', 'تحويل لأحمد (I4:J8)'],
      ['2023-07-10', 'أحمد', PERSON_DIRECTIONS.OWED_TO_ME, 1500, 'EGP', 1, 'نشط', 'طلب تحويل لأحمد (I4:J8)'],
      ['2023-07-15', 'أحمد', PERSON_DIRECTIONS.OWED_TO_ME, 1000, 'EGP', 1, 'نشط', 'تحويل انستا ليلة الجوازات لأحمد (I4:J8)']
    ];

    ahmedRows.forEach((entry) => {
      const pId = padId_('P', nextPNum++);
      const rIdx = shPpl.getLastRow() + 1;
      shPpl.getRange(rIdx, 1, 1, 11).setValues([[
        pId,
        entry[0],
        entry[1],
        entry[2],
        entry[3],
        entry[4],
        `=IF(E${rIdx}="","",IF(LEFT(D${rIdx},2)="لي",E${rIdx},-E${rIdx}))`,
        entry[5],
        `=IF(G${rIdx}="","",ROUND(G${rIdx}*H${rIdx},2))`,
        entry[6],
        entry[7]
      ]]);
      shPpl.getRange(rIdx, 2).setNumberFormat('yyyy-mm-dd');
      shPpl.getRange(rIdx, 5).setNumberFormat('#,##0.##');
      shPpl.getRange(rIdx, 7).setNumberFormat('#,##0.##');
      shPpl.getRange(rIdx, 8).setNumberFormat('#,##0.####');
      shPpl.getRange(rIdx, 9).setNumberFormat('#,##0.00');
    });

    ensurePersonInSummarySheet_(shPplSum, 'أحمد');
    SpreadsheetApp.flush();
    props.setProperty('AHMED_I4_J8_MIGRATED_V1', '1');
  } finally {
    lock.releaseLock();
  }
}

// =====================================================================
// الكاش السريع في السحابة (CacheService) لتقليل زمن التحميل من ثوانٍ إلى أجزاء من الثانية
// =====================================================================

function putChunkedCache_(keyPrefix, jsonStr, ttlSeconds) {
  try {
    const cache = CacheService.getScriptCache();
    const chunkSize = 85000;
    const chunks = [];
    for (let i = 0; i < jsonStr.length; i += chunkSize) {
      chunks.push(jsonStr.slice(i, i + chunkSize));
    }
    const batch = {};
    batch[`${keyPrefix}_LEN`] = String(chunks.length);
    for (let i = 0; i < chunks.length; i++) {
      batch[`${keyPrefix}_${i}`] = chunks[i];
    }
    cache.putAll(batch, ttlSeconds || 300);
  } catch (e) {}
}

function getChunkedCache_(keyPrefix) {
  try {
    const cache = CacheService.getScriptCache();
    const lenStr = cache.get(`${keyPrefix}_LEN`);
    if (!lenStr) return null;
    const count = Number(lenStr);
    if (!count || count <= 0 || count > 10) return null;
    const keys = [];
    for (let i = 0; i < count; i++) keys.push(`${keyPrefix}_${i}`);
    const map = cache.getAll(keys);
    let full = '';
    for (let i = 0; i < count; i++) {
      if (!map[keys[i]]) return null;
      full += map[keys[i]];
    }
    return JSON.parse(full);
  } catch (e) {
    return null;
  }
}

function invalidateAppCache_() {
  try {
    const cache = CacheService.getScriptCache();
    cache.removeAll(['LEARNED_RULES_V1', 'APP_SNAP_V2_LEN', 'APP_SNAP_V2_0', 'APP_SNAP_V2_1', 'APP_SNAP_V2_2', 'APP_SNAP_V2_3']);
  } catch (e) {}
}

function applyStealthSheetVisibility_(ss, shouldHide) {
  if (!ss || typeof ss.getSheetByName !== 'function') return;
  const targetNames = [SHEET_NAMES.ARCHIVE_FOREIGN, SHEET_NAMES.WALLETS];
  targetNames.forEach((name) => {
    try {
      const sh = ss.getSheetByName(name);
      if (!sh) return;
      if (shouldHide) {
        if (typeof sh.hideSheet === 'function' && (typeof sh.isSheetHidden !== 'function' || !sh.isSheetHidden())) {
          sh.hideSheet();
        }
      } else {
        if (typeof sh.showSheet === 'function' && (typeof sh.isSheetHidden !== 'function' || sh.isSheetHidden())) {
          sh.showSheet();
        }
      }
    } catch (e) {}
  });
}

function buildPeopleSummaryList_(peopleEntries, dirMap, liveRates) {
  const peopleMap = {};
  (peopleEntries || []).forEach((entry) => {
    const person = entry.person;
    const dirInfo = dirMap[person];
    if (dirInfo && dirInfo.status === 'محذوف') return;
    if (!peopleMap[person]) {
      peopleMap[person] = {
        person: person,
        phone: dirInfo ? dirInfo.phone : '',
        balances: { EGP: 0, USD: 0, SAR: 0, EUR: 0, GOLD_24K: 0, GOLD_21K: 0 },
        liveEgpEquivalent: 0,
        activeCount: 0,
        totalCount: 0,
        lastDate: entry.date
      };
    }
    peopleMap[person].totalCount += 1;
    if (entry.date > peopleMap[person].lastDate) peopleMap[person].lastDate = entry.date;
    if (entry.cycle === 'نشط') {
      peopleMap[person].activeCount += 1;
      peopleMap[person].balances[entry.currency] = (peopleMap[person].balances[entry.currency] || 0) + entry.signedEffect;
    }
  });

  Object.keys(dirMap || {}).forEach((pName) => {
    const d = dirMap[pName];
    if (d.status === 'محذوف') return;
    if (!peopleMap[pName]) {
      peopleMap[pName] = {
        person: pName,
        phone: d.phone || '',
        balances: { EGP: 0, USD: 0, SAR: 0, EUR: 0, GOLD_24K: 0, GOLD_21K: 0 },
        liveEgpEquivalent: 0,
        activeCount: 0,
        totalCount: 0,
        lastDate: ''
      };
    } else if (d.phone && !peopleMap[pName].phone) {
      peopleMap[pName].phone = d.phone;
    }
  });

  return Object.values(peopleMap).map((pm) => {
    let egpEq = 0;
    Object.keys(pm.balances).forEach((cur) => {
      const bal = pm.balances[cur] || 0;
      const rt = liveRates[cur] ? liveRates[cur].rate : 1;
      egpEq += bal * rt;
    });
    pm.liveEgpEquivalent = Math.round(egpEq * 100) / 100;
    pm.status = Math.abs(pm.liveEgpEquivalent) < 1 ? 'خالص' : pm.liveEgpEquivalent > 0 ? 'لي عنده' : 'له عندي';
    return pm;
  }).sort((a, b) => Math.abs(b.liveEgpEquivalent) - Math.abs(a.liveEgpEquivalent) || b.totalCount - a.totalCount);
}

function getRawAppSnapshot_(forceRefresh, includeVault) {
  const ss = getTargetSpreadsheet_();
  ensureAhmedLedgerMigrated_(ss);
  ensureForeignArchiveRebuiltV2_(ss);

  const stealthEnabled = isStealthVaultEnabled_();
  const vaultAllowed = !stealthEnabled || Boolean(includeVault);
  applyStealthSheetVisibility_(ss, stealthEnabled);

  const liveRates = vaultAllowed
    ? getLivePortfolioRates(Boolean(forceRefresh))
    : { EGP: { rate: 1, source: 'ثابت', dateUsed: getTodayCairoStr_() } };
  const bankRates = vaultAllowed && typeof getEgyptianBankRates === 'function'
    ? getEgyptianBankRates(Boolean(forceRefresh))
    : null;

  // 1) Read Transactions
  const shTx = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
  const allTx = [];
  if (shTx && shTx.getLastRow() >= 2) {
    const rawTx = shTx.getRange(2, 1, shTx.getLastRow() - 1, 14).getValues();
    for (let i = 0; i < rawTx.length; i++) {
      const r = rawTx[i];
      if (!r[0] && !r[3]) continue;
      const dt = normalizeDateStr_(r[1]);
      const amt = Number(r[5]) || 0;
      const rt = Number(r[7]) || 1;
      const egp = r[8] !== '' && r[8] !== null ? Number(r[8]) : Math.round(amt * rt * 100) / 100;
      allTx.push({
        id: String(r[0]),
        date: dt,
        type: String(r[2] || 'مصروف'),
        item: String(r[3] || ''),
        category: String(r[4] || 'أخرى'),
        amount: amt,
        currency: String(r[6] || 'EGP'),
        rate: rt,
        egpValue: egp,
        rateSource: String(r[9] || ''),
        person: String(r[10] || ''),
        month: dt.slice(0, 7),
        year: dt.slice(0, 4),
        notes: String(r[13] || '')
      });
    }
  }
  allTx.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

  // 2) Read People Directory + Ledger
  const dirMap = readPeopleDirectoryMap_(ss);
  const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
  const peopleEntries = [];

  if (shPpl && shPpl.getLastRow() >= 2) {
    const rawPpl = shPpl.getRange(2, 1, shPpl.getLastRow() - 1, 11).getValues();
    for (let i = 0; i < rawPpl.length; i++) {
      const r = rawPpl[i];
      if (!r[0] && !r[2]) continue;
      const person = String(r[2] || '').trim();
      const cur = String(r[5] || 'EGP').trim();
      const amt = Number(r[4]) || 0;
      const dir = String(r[3] || '');
      const signed = dir.indexOf('لي') === 0 ? amt : -amt;
      const rt = Number(r[7]) || 1;
      const cycle = String(r[9] || 'نشط');
      const dt = normalizeDateStr_(r[1]);

      peopleEntries.push({
        id: String(r[0]),
        date: dt,
        person: person,
        direction: dir,
        amount: amt,
        currency: cur,
        signedEffect: signed,
        rate: rt,
        egpEffect: Math.round(signed * rt * 100) / 100,
        cycle: cycle,
        notes: String(r[10] || '')
      });
    }
  }

  const visibleTx = vaultAllowed ? allTx : allTx.filter((t) => !isTxSensitiveFxOrGold_(t));
  const visiblePeopleEntries = vaultAllowed
    ? peopleEntries
    : peopleEntries.filter((e) => String(e.currency || 'EGP').toUpperCase() === 'EGP');
  const peopleSummary = buildPeopleSummaryList_(visiblePeopleEntries, dirMap, liveRates);
  const peopleList = Array.from(new Set(peopleSummary.map((p) => p.person).filter(Boolean)));

  // 3) Read Foreign Archive & FX History only when vault is allowed
  let foreignArchive = null;
  let walletSource = 'locked';
  let wallets = [];
  let totalPortfolioEgp = 0;
  let sortedFxHistory = [];

  if (vaultAllowed) {
    foreignArchive = readForeignArchiveData_(ss);
    const shFx = ss.getSheetByName(SHEET_NAMES.WALLETS);
    const walletBalances = { USD: 0, SAR: 0, EUR: 0, GOLD_24K: 0, GOLD_21K: 0 };
    const fxHistory = [];
    if (shFx && shFx.getLastRow() >= 2) {
      const rawFx = shFx.getRange(2, 1, shFx.getLastRow() - 1, 12).getValues();
      for (let i = 0; i < rawFx.length; i++) {
        const r = rawFx[i];
        if (!r[0] && !r[3]) continue;
        const cur = String(r[3] || '');
        const amt = Number(r[4]) || 0;
        const rt = Number(r[5]) || 1;
        const cycle = String(r[10] || '');
        const dt = normalizeDateStr_(r[1]);
        if (cycle.indexOf('نشط') === 0 && walletBalances.hasOwnProperty(cur)) {
          walletBalances[cur] += amt;
        }
        fxHistory.push({
          id: String(r[0]),
          date: dt,
          op: String(r[2] || ''),
          currency: cur,
          amount: amt,
          rate: rt,
          egpValue: Math.round(amt * rt * 100) / 100,
          rateSource: String(r[7] || ''),
          cycle: cycle,
          notes: String(r[11] || '')
        });
      }
    }

    walletSource = 'fx_ledger';
    const archiveLastPb = foreignArchive && foreignArchive.lastRow && foreignArchive.lastRow.parsedBalances;
    if (archiveLastPb) {
      const hasArchiveVals = [
        archiveLastPb.usd,
        archiveLastPb.sar,
        archiveLastPb.eur,
        archiveLastPb.gold24k,
        archiveLastPb.gold21k
      ].some((v) => v !== null && v !== undefined && !isNaN(v));
      if (hasArchiveVals) {
        walletSource = 'archive_last_row';
        walletBalances.USD = archiveLastPb.usd !== null && !isNaN(archiveLastPb.usd) ? archiveLastPb.usd : 0;
        walletBalances.SAR = archiveLastPb.sar !== null && !isNaN(archiveLastPb.sar) ? archiveLastPb.sar : 0;
        walletBalances.EUR = archiveLastPb.eur !== null && !isNaN(archiveLastPb.eur) ? archiveLastPb.eur : 0;
        walletBalances.GOLD_24K = archiveLastPb.gold24k !== null && !isNaN(archiveLastPb.gold24k) ? archiveLastPb.gold24k : 0;
        walletBalances.GOLD_21K = archiveLastPb.gold21k !== null && !isNaN(archiveLastPb.gold21k) ? archiveLastPb.gold21k : 0;
      }
    }

    wallets = Object.keys(walletBalances).map((cur) => {
      const bal = Math.round(walletBalances[cur] * 100) / 100;
      const rateObj = liveRates[cur] || { rate: 1, source: 'افتراضي', dateUsed: getTodayCairoStr_() };
      const egpVal = Math.round(bal * rateObj.rate * 100) / 100;
      totalPortfolioEgp += egpVal;
      return {
        currency: cur,
        label: CURRENCY_META[cur].label,
        unit: CURRENCY_META[cur].unit,
        balance: bal,
        liveRate: rateObj.rate,
        rateSource: rateObj.source,
        egpValue: egpVal
      };
    });

    sortedFxHistory = fxHistory.slice().sort((a, b) => {
      const aAct = String(a.cycle || '').indexOf('نشط') === 0 ? 0 : 1;
      const bAct = String(b.cycle || '').indexOf('نشط') === 0 ? 0 : 1;
      if (aAct !== bAct) return aAct - bAct;
      return b.date.localeCompare(a.date);
    }).slice(0, 80);
  }

  const rawRules = loadLearnedRulesSafe_();
  const visibleRules = (vaultAllowed ? rawRules : rawRules.filter((r) => !isTxSensitiveFxOrGold_(r))).slice(0, 100);

  const activeSheetUrl = ss.getUrl() || `https://docs.google.com/spreadsheets/d/${ss.getId()}/edit`;
  const origId = typeof ORIGINAL_SPREADSHEET_ID !== 'undefined' ? ORIGINAL_SPREADSHEET_ID : '1dWYokjW3QVkTUiPeuS-3W_AQB8fKpgxxzWrfQsPLCpA';
  const originalSheetUrl = vaultAllowed ? `https://docs.google.com/spreadsheets/d/${origId}/edit` : '';

  const snap = {
    todayStr: getTodayCairoStr_(),
    stealthEnabled: stealthEnabled,
    vaultLocked: !vaultAllowed,
    hasVaultPasscode: Boolean(getVaultPasscode_()),
    allTx: visibleTx,
    peopleList: peopleList,
    peopleSummary: peopleSummary,
    peopleEntries: visiblePeopleEntries.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 150),
    wallets: wallets,
    walletSource: walletSource,
    totalPortfolioEgp: Math.round(totalPortfolioEgp * 100) / 100,
    fxHistory: sortedFxHistory,
    bankRates: bankRates,
    foreignArchive: foreignArchive,
    learnedRules: visibleRules,
    sheetUrls: {
      activeName: ss.getName() || 'حساباتي_المنصة_الذكية',
      activeUrl: activeSheetUrl,
      originalName: vaultAllowed ? 'حساباتى (الشيت الأصلي القديم)' : '',
      originalUrl: originalSheetUrl
    }
  };

  return snap;
}

/**
 * جلب كافة بيانات الداشبورد والأشخاص والمحافظ للواجهة في استدعاء واحد فائق السرعة
 */
function getDashboardAndAppData(filters, includeVault) {
  const f = filters || {};
  const snap = getRawAppSnapshot_(Boolean(f.forceRefresh), Boolean(includeVault));
  const allTx = snap.allTx || [];
  const vaultLocked = Boolean(snap.vaultLocked);

  const startDate = f.startDate || '';
  const endDate = f.endDate || '';
  const typeFilter = f.type || 'الكل';
  const catFilter = f.category || 'الكل';
  const curFilter = f.currency || 'الكل';
  const personFilter = f.person || 'الكل';
  const searchQ = normalizeArabicDigitsAndText_(f.search || '').toLowerCase();

  const hasFilter = Boolean(startDate || endDate || typeFilter !== 'الكل' || catFilter !== 'الكل' || curFilter !== 'الكل' || personFilter !== 'الكل' || searchQ);
  const filtered = hasFilter
    ? allTx.filter((t) => {
        if (startDate && t.date < startDate) return false;
        if (endDate && t.date > endDate) return false;
        if (typeFilter !== 'الكل' && t.type !== typeFilter) return false;
        if (catFilter !== 'الكل' && t.category !== catFilter) return false;
        if (curFilter !== 'الكل' && t.currency !== curFilter) return false;
        if (personFilter !== 'الكل' && t.person !== personFilter) return false;
        if (searchQ) {
          const hay = normalizeArabicDigitsAndText_(`${t.item} ${t.category} ${t.person} ${t.notes}`).toLowerCase();
          if (hay.indexOf(searchQ) < 0) return false;
        }
        return true;
      })
    : allTx;

  let totalExpensesEgp = 0;
  let totalIncomeEgp = 0;
  let totalGoldInvestEgp = 0;
  const catTotals = {};
  const monthTotals = {};
  const curTotals = {};

  filtered.forEach((t) => {
    if (t.type === 'مصروف') {
      totalExpensesEgp += t.egpValue;
      catTotals[t.category] = catTotals[t.category] || { category: t.category, totalEgp: 0, count: 0 };
      catTotals[t.category].totalEgp += t.egpValue;
      catTotals[t.category].count += 1;
    } else if (t.type === 'إيراد') {
      totalIncomeEgp += t.egpValue;
    } else if (t.type === 'ذهب واستثمار') {
      totalGoldInvestEgp += t.egpValue;
    }

    if (t.type === 'مصروف' || t.type === 'إيراد') {
      monthTotals[t.month] = monthTotals[t.month] || { month: t.month, expensesEgp: 0, incomeEgp: 0 };
      if (t.type === 'مصروف') monthTotals[t.month].expensesEgp += t.egpValue;
      if (t.type === 'إيراد') monthTotals[t.month].incomeEgp += t.egpValue;
    }

    curTotals[t.currency] = curTotals[t.currency] || { currency: t.currency, expenses: 0, income: 0 };
    if (t.type === 'مصروف') curTotals[t.currency].expenses += t.amount;
    if (t.type === 'إيراد') curTotals[t.currency].income += t.amount;
  });

  const categoryBreakdown = Object.values(catTotals)
    .sort((a, b) => b.totalEgp - a.totalEgp)
    .map((c) => ({
      category: c.category,
      totalEgp: Math.round(c.totalEgp * 100) / 100,
      count: c.count,
      percent: totalExpensesEgp > 0 ? Math.round((c.totalEgp / totalExpensesEgp) * 1000) / 10 : 0
    }));

  const monthlyTrend = Object.values(monthTotals)
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-12);

  const publicCats = UNIFIED_CATEGORIES.filter((c) => c !== 'تغيير عملة' && c !== 'ذهب واستثمار');
  const publicTypes = TX_TYPES.filter((t) => t !== 'تغيير عملة' && t !== 'ذهب واستثمار');

  return {
    ok: true,
    todayStr: snap.todayStr,
    hasGeminiKey: Boolean(getGeminiApiKey_()),
    stealthEnabled: Boolean(snap.stealthEnabled),
    vaultLocked: vaultLocked,
    hasVaultPasscode: Boolean(snap.hasVaultPasscode),
    walletSource: snap.walletSource,
    categories: vaultLocked ? publicCats : UNIFIED_CATEGORIES,
    txTypes: vaultLocked ? publicTypes : TX_TYPES,
    peopleList: snap.peopleList,
    currencies: vaultLocked ? ['EGP'] : Object.keys(CURRENCY_META),
    sheetUrls: snap.sheetUrls,
    kpis: {
      totalExpensesEgp: Math.round(totalExpensesEgp * 100) / 100,
      totalIncomeEgp: Math.round(totalIncomeEgp * 100) / 100,
      totalGoldInvestEgp: vaultLocked ? 0 : Math.round(totalGoldInvestEgp * 100) / 100,
      netEgp: Math.round((totalIncomeEgp - totalExpensesEgp) * 100) / 100,
      txCount: filtered.length
    },
    categoryBreakdown: categoryBreakdown,
    monthlyTrend: monthlyTrend,
    currencyTotals: Object.values(curTotals),
    allTransactions: !hasFilter ? allTx : undefined,
    transactions: filtered.slice(0, 200),
    peopleSummary: snap.peopleSummary,
    peopleEntries: snap.peopleEntries,
    wallets: snap.wallets,
    totalPortfolioEgp: snap.totalPortfolioEgp,
    fxHistory: snap.fxHistory,
    bankRates: snap.bankRates,
    foreignArchive: snap.foreignArchive,
    learnedRules: snap.learnedRules
  };
}

function findMatchingRowNumber_(sheet, colCount, strictPred, loosePred) {
  if (!sheet || sheet.getLastRow() < 2) return -1;
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, colCount).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    if (strictPred(rows[i])) return i + 2;
  }
  if (loosePred) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (loosePred(rows[i])) return i + 2;
    }
  }
  return -1;
}

function deleteMatchingLinkedRow_(sheet, colCount, strictPred, loosePred) {
  const rowNum = findMatchingRowNumber_(sheet, colCount, strictPred, loosePred);
  if (rowNum >= 2) {
    sheet.deleteRow(rowNum);
    return true;
  }
  return false;
}

function findLinkedRowsForTx_(ss, oldMeta) {
  const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
  const shFx = ss.getSheetByName(SHEET_NAMES.WALLETS);
  let pplRowNum = -1;
  let fxRowNum = -1;

  if (shPpl && oldMeta.person) {
    const pplBase = (pr) =>
      normalizeDateStr_(pr[1]) === oldMeta.dateStr &&
      String(pr[2] || '').trim() === oldMeta.person &&
      String(pr[5] || 'EGP').trim() === oldMeta.currency &&
      Math.abs((Number(pr[4]) || 0) - oldMeta.amount) < 0.01 &&
      String(pr[9] || 'نشط').trim() === 'نشط';
    pplRowNum = findMatchingRowNumber_(
      shPpl,
      11,
      (pr) => pplBase(pr) && (String(pr[10] || '').trim() === oldMeta.expectedNotes || (oldMeta.itemTitle && String(pr[10] || '').indexOf(oldMeta.itemTitle) === 0)),
      oldMeta.txType === 'أشخاص' ? pplBase : null
    );
  }

  if (shFx && (oldMeta.currency !== 'EGP' || oldMeta.txType === 'تغيير عملة' || oldMeta.txType === 'ذهب واستثمار')) {
    const fxBase = (fr) =>
      String(fr[10] || '').indexOf('نشط') === 0 &&
      String(fr[2] || '').indexOf('رصيد افتتاحي') !== 0 &&
      normalizeDateStr_(fr[1]) === oldMeta.dateStr &&
      String(fr[3] || '').trim() === oldMeta.currency &&
      Math.abs(Math.abs(Number(fr[4]) || 0) - oldMeta.amount) < 0.01;
    fxRowNum = findMatchingRowNumber_(
      shFx,
      12,
      (fr) => fxBase(fr) && (String(fr[11] || '').trim() === oldMeta.expectedNotes || (oldMeta.itemTitle && String(fr[11] || '').indexOf(oldMeta.itemTitle) === 0)),
      fxBase
    );
  }
  return { shPpl: shPpl, pplRowNum: pplRowNum, shFx: shFx, fxRowNum: fxRowNum };
}

function extractTxRowMeta_(r) {
  const dateStr = normalizeDateStr_(r[1]);
  const txType = String(r[2] || '').trim();
  const itemTitle = String(r[3] || '').trim();
  const amount = Math.abs(Number(r[5]) || 0);
  const currency = String(r[6] || 'EGP').trim();
  const person = String(r[10] || '').trim();
  const txNotes = String(r[13] || '').trim();
  return {
    dateStr: dateStr,
    txType: txType,
    itemTitle: itemTitle,
    amount: amount,
    currency: currency,
    person: person,
    txNotes: txNotes,
    expectedNotes: itemTitle + (txNotes ? ` | ${txNotes}` : '')
  };
}

/**
 * تعديل معاملة موجودة بواسطة TX-ID مع تحديث القيد المرتبط في حسابات الأشخاص والأرصدة والعملات
 */
function updateTransactionById(txId, raw, vaultPin) {
  if (!raw || !raw.amount || Number(raw.amount) <= 0) {
    return { ok: false, error: 'من فضلك أدخل مبلغاً صحيحاً أكبر من صفر.' };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getTargetSpreadsheet_();
    const shTx = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
    const shPplSum = ss.getSheetByName(SHEET_NAMES.PEOPLE_SUMMARY);
    const shRules = ss.getSheetByName(SHEET_NAMES.RULES);
    if (!shTx || shTx.getLastRow() < 2) return { ok: false, error: 'لم يتم العثور على المعاملة.' };

    const rows = shTx.getRange(2, 1, shTx.getLastRow() - 1, 14).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === String(txId).trim()) {
        const txRowNum = i + 2;
        const oldMeta = extractTxRowMeta_(rows[i]);
        const linked = findLinkedRowsForTx_(ss, oldMeta);
        const d = normalizeIncomingTxItem_(raw);

        writeTxRowAt_(shTx, txRowNum, String(rows[i][0]).trim(), d);

        const wantsPpl = Boolean(linked.shPpl && d.person && (d.txType === 'أشخاص' || d.linkToPersonDebt));
        if (linked.pplRowNum >= 2 && wantsPpl) {
          const existingPId = String(linked.shPpl.getRange(linked.pplRowNum, 1).getValue() || '').trim() || padId_('P', getNextIdNumber_(linked.shPpl, 'P'));
          writePeopleRowAt_(linked.shPpl, linked.pplRowNum, existingPId, d);
          ensurePersonInSummarySheet_(shPplSum, d.person);
          ensurePersonInDirectory_(ss, d.person, '');
        } else if (linked.pplRowNum >= 2 && !wantsPpl) {
          linked.shPpl.deleteRow(linked.pplRowNum);
        } else if (linked.pplRowNum < 2 && wantsPpl) {
          const newPId = padId_('P', getNextIdNumber_(linked.shPpl, 'P'));
          writePeopleRowAt_(linked.shPpl, linked.shPpl.getLastRow() + 1, newPId, d);
          ensurePersonInSummarySheet_(shPplSum, d.person);
          ensurePersonInDirectory_(ss, d.person, '');
        }

        const wantsFx = Boolean(
          linked.shFx &&
          (d.currency !== 'EGP' || d.txType === 'تغيير عملة' || d.txType === 'ذهب واستثمار') &&
          (linked.fxRowNum >= 2 || d.dateStr > '2026-11-26')
        );
        const fxMeta = computeFxRowMeta_(d.txType, d.currency, d.amount, d.rate, raw);
        if (linked.fxRowNum >= 2 && wantsFx) {
          const existingFxId = String(linked.shFx.getRange(linked.fxRowNum, 1).getValue() || '').trim() || padId_('FX', getNextIdNumber_(linked.shFx, 'FX'));
          const existingCycle = String(linked.shFx.getRange(linked.fxRowNum, 11).getValue() || 'نشط (بعد 2026-08-23)');
          writeFxRowAt_(linked.shFx, linked.fxRowNum, existingFxId, Object.assign({}, d, fxMeta), existingCycle);
        } else if (linked.fxRowNum >= 2 && !wantsFx) {
          linked.shFx.deleteRow(linked.fxRowNum);
        } else if (linked.fxRowNum < 2 && wantsFx) {
          const newFxId = padId_('FX', getNextIdNumber_(linked.shFx, 'FX'));
          writeFxRowAt_(linked.shFx, linked.shFx.getLastRow() + 1, newFxId, Object.assign({}, d, fxMeta), 'نشط (بعد 2026-08-23)');
        }

        if (shRules && raw.rememberRule && d.itemTitle && d.category !== 'أخرى') {
          upsertLearnedRule_(shRules, d.itemTitle, d.category, d.txType, d.currency, d.person);
        }

        SpreadsheetApp.flush();
        invalidateAppCache_();
        return {
          ok: true,
          updatedId: txId,
          message: `تم تحديث المعاملة ${txId} بنجاح ومزامنة الشيت.`,
          freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin))
        };
      }
    }
    return { ok: false, error: 'ID المعاملة غير موجود.' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * حذف معاملة بواسطة ID (مع تنظيف أي قيد مرتبط في حسابات الأشخاص والأرصدة والعملات)
 */
function deleteTransactionById(txId, vaultPin) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getTargetSpreadsheet_();
    const shTx = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
    if (!shTx || shTx.getLastRow() < 2) return { ok: false, error: 'لم يتم العثور على المعاملة.' };
    const rows = shTx.getRange(2, 1, shTx.getLastRow() - 1, 14).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === String(txId).trim()) {
        const oldMeta = extractTxRowMeta_(rows[i]);
        const linked = findLinkedRowsForTx_(ss, oldMeta);

        shTx.deleteRow(i + 2);
        if (linked.pplRowNum >= 2) linked.shPpl.deleteRow(linked.pplRowNum);
        if (linked.fxRowNum >= 2) linked.shFx.deleteRow(linked.fxRowNum);

        SpreadsheetApp.flush();
        invalidateAppCache_();
        return { ok: true, deletedId: txId, freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin)) };
      }
    }
    return { ok: false, error: 'ID غير موجود.' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * حذف حركة فردية من سجل حسابات الأشخاص بواسطة P-ID (مع حذف المعاملة المرتبطة إن وُجدت)
 */
function deletePersonEntryById(pId, vaultPin) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getTargetSpreadsheet_();
    const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
    if (!shPpl || shPpl.getLastRow() < 2) return { ok: false, error: 'سجل الأشخاص فارغ.' };
    const rows = shPpl.getRange(2, 1, shPpl.getLastRow() - 1, 11).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === String(pId).trim()) {
        const r = rows[i];
        const dateStr = normalizeDateStr_(r[1]);
        const person = String(r[2] || '').trim();
        const amount = Math.abs(Number(r[4]) || 0);
        const currency = String(r[5] || 'EGP').trim();
        const pNotes = String(r[10] || '').trim();

        shPpl.deleteRow(i + 2);

        const shTx = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
        const txBase = (tr) =>
          normalizeDateStr_(tr[1]) === dateStr &&
          String(tr[2] || '').trim() === 'أشخاص' &&
          String(tr[10] || '').trim() === person &&
          String(tr[6] || 'EGP').trim() === currency &&
          Math.abs((Number(tr[5]) || 0) - amount) < 0.01;
        deleteMatchingLinkedRow_(
          shTx,
          14,
          (tr) => {
            if (!txBase(tr)) return false;
            const item = String(tr[3] || '').trim();
            const n = String(tr[13] || '').trim();
            const joined = item + (n ? ` | ${n}` : '');
            return pNotes === joined || (item && pNotes.indexOf(item) === 0);
          },
          txBase
        );

        if (currency !== 'EGP') {
          const shFx = ss.getSheetByName(SHEET_NAMES.WALLETS);
          const fxBase = (fr) =>
            normalizeDateStr_(fr[1]) === dateStr &&
            String(fr[3] || '').trim() === currency &&
            Math.abs(Math.abs(Number(fr[4]) || 0) - amount) < 0.01;
          deleteMatchingLinkedRow_(
            shFx,
            12,
            (fr) => fxBase(fr) && String(fr[11] || '').trim() === pNotes,
            fxBase
          );
        }

        SpreadsheetApp.flush();
        invalidateAppCache_();
        return { ok: true, deletedId: pId, freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin)) };
      }
    }
    return { ok: false, error: 'رقم الحركة غير موجود في سجل الأشخاص.' };
  } finally {
    lock.releaseLock();
  }
}

/**
 * تسوية حساب شخص بالكامل وإغلاق دورته الحالية
 */
function settlePersonBalance(personName, note, vaultPin) {
  const ss = getTargetSpreadsheet_();
  const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
  if (!shPpl || shPpl.getLastRow() < 2) return { ok: false };
  const rows = shPpl.getRange(2, 1, shPpl.getLastRow() - 1, 11).getValues();
  const markTime = getTodayCairoStr_();
  let updated = 0;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][2]).trim() === personName && String(rows[i][9]).trim() === 'نشط') {
      shPpl.getRange(i + 2, 10).setValue(`مسوّى (${markTime})`);
      updated++;
    }
  }
  invalidateAppCache_();
  return { ok: true, settledCount: updated, person: personName, note: note || '', freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin)) };
}

/**
 * تحديث أسعار الصرف لأي صفوف أجنبية بدون سعر صرف
 */
function backfillMissingRatesInSheet(vaultPin) {
  const ss = getTargetSpreadsheet_();
  const shTx = ss.getSheetByName(SHEET_NAMES.TRANSACTIONS);
  if (!shTx || shTx.getLastRow() < 2) return { ok: true, updated: 0 };
  const rows = shTx.getRange(2, 1, shTx.getLastRow() - 1, 10).getValues();
  let updated = 0;
  for (let i = 0; i < rows.length; i++) {
    const cur = String(rows[i][6] || 'EGP');
    const rt = Number(rows[i][7]) || 0;
    const src = String(rows[i][9] || '');
    if (cur !== 'EGP' && (rt <= 1 || src.indexOf('تقديري') >= 0)) {
      const dt = normalizeDateStr_(rows[i][1]);
      const fetched = getRateForDate(cur, dt);
      if (fetched.ok) {
        shTx.getRange(i + 2, 8).setValue(fetched.rate);
        shTx.getRange(i + 2, 10).setValue(fetched.source);
        updated++;
      }
    }
  }
  invalidateAppCache_();
  return { ok: true, updated: updated, freshData: getDashboardAndAppData({ forceRefresh: true }, isVaultAuthorized_(vaultPin)) };
}

// =====================================================================
// دليل الأشخاص: الإضافة، الحذف، وحفظ أرقام الواتساب في السحابة
// =====================================================================

function normalizeWhatsAppPhone_(rawPhone) {
  let digits = String(rawPhone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.indexOf('00') === 0) {
    digits = digits.slice(2);
  }
  // Egyptian mobile numbers: 010/011/012/015xxxxxxxx -> 201xxxxxxxxx
  if (digits.length === 11 && digits.indexOf('01') === 0) {
    digits = '2' + digits;
  }
  return digits;
}

function ensurePeopleDirectorySheet_(ss) {
  let sh = ss.getSheetByName(SHEET_NAMES.PEOPLE_DIRECTORY);
  if (sh) return sh;

  sh = ss.insertSheet(SHEET_NAMES.PEOPLE_DIRECTORY);
  sh.setRightToLeft(true);
  sh.getRange(1, 1, 1, 4).setValues([['الشخص', 'رقم الواتساب', 'الحالة', 'ملاحظات']])
    .setFontWeight('bold')
    .setBackground('#4338ca')
    .setFontColor('#ffffff');
  sh.setFrozenRows(1);

  const seedSet = {};
  KNOWN_PEOPLE.forEach((p) => { seedSet[p] = true; });
  const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
  if (shPpl && shPpl.getLastRow() >= 2) {
    const names = shPpl.getRange(2, 3, shPpl.getLastRow() - 1, 1).getValues();
    names.forEach((r) => {
      const nm = String(r[0] || '').trim();
      if (nm) seedSet[nm] = true;
    });
  }

  const rows = Object.keys(seedSet).map((p) => [p, '', 'نشط', '']);
  if (rows.length > 0) {
    sh.getRange(2, 1, rows.length, 4).setValues(rows);
    sh.getRange(2, 2, rows.length, 1).setNumberFormat('@');
  }
  return sh;
}

function readPeopleDirectoryMap_(ss) {
  const sh = ensurePeopleDirectorySheet_(ss);
  const map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  rows.forEach((r) => {
    const name = String(r[0] || '').trim();
    if (!name) return;
    map[name] = {
      person: name,
      phone: String(r[1] || '').trim(),
      status: String(r[2] || 'نشط').trim() || 'نشط',
      notes: String(r[3] || '').trim()
    };
  });
  return map;
}

function ensurePersonInDirectory_(ss, personName, phone) {
  const name = String(personName || '').trim();
  if (!name) return;
  const sh = ensurePeopleDirectorySheet_(ss);
  const cleanPhone = normalizeWhatsAppPhone_(phone);
  const lastRow = sh.getLastRow();
  if (lastRow >= 2) {
    const rows = sh.getRange(2, 1, lastRow - 1, 4).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === name) {
        sh.getRange(i + 2, 3).setValue('نشط');
        if (cleanPhone) {
          sh.getRange(i + 2, 2).setNumberFormat('@').setValue(cleanPhone);
        }
        return;
      }
    }
  }
  const r = lastRow + 1;
  sh.getRange(r, 2).setNumberFormat('@');
  sh.getRange(r, 1, 1, 4).setValues([[name, cleanPhone, 'نشط', '']]);
}

function addPersonToDirectory(personName, phone, vaultPin) {
  const name = String(personName || '').trim();
  if (!name) return { ok: false, error: 'من فضلك اكتب اسم الشخص.' };
  const ss = getTargetSpreadsheet_();
  ensurePersonInDirectory_(ss, name, phone);
  const shPplSum = ss.getSheetByName(SHEET_NAMES.PEOPLE_SUMMARY);
  ensurePersonInSummarySheet_(shPplSum, name);
  SpreadsheetApp.flush();
  invalidateAppCache_();
  return { ok: true, person: name, phone: normalizeWhatsAppPhone_(phone), freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin)) };
}

function savePersonPhone(personName, phone) {
  const name = String(personName || '').trim();
  const cleanPhone = normalizeWhatsAppPhone_(phone);
  if (!name) return { ok: false, error: 'اسم الشخص غير محدد.' };
  if (!cleanPhone) return { ok: false, error: 'من فضلك أدخل رقم واتساب صحيح.' };
  const ss = getTargetSpreadsheet_();
  ensurePersonInDirectory_(ss, name, cleanPhone);
  SpreadsheetApp.flush();
  invalidateAppCache_();
  return { ok: true, person: name, phone: cleanPhone };
}

function deletePersonFromDirectory(personName, deleteHistory, vaultPin) {
  const name = String(personName || '').trim();
  if (!name) return { ok: false, error: 'اسم الشخص غير محدد.' };
  const ss = getTargetSpreadsheet_();
  const shDir = ensurePeopleDirectorySheet_(ss);
  const shPpl = ss.getSheetByName(SHEET_NAMES.PEOPLE);
  const shPplSum = ss.getSheetByName(SHEET_NAMES.PEOPLE_SUMMARY);

  let hasRows = false;
  if (shPpl && shPpl.getLastRow() >= 2) {
    const rows = shPpl.getRange(2, 1, shPpl.getLastRow() - 1, 3).getValues();
    if (deleteHistory) {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (String(rows[i][2]).trim() === name) {
          shPpl.deleteRow(i + 2);
        }
      }
    } else {
      hasRows = rows.some((r) => String(r[2]).trim() === name);
    }
  }

  // Remove from ملخص الأشخاص
  if (shPplSum && shPplSum.getLastRow() >= 2) {
    const sumNames = shPplSum.getRange(2, 1, shPplSum.getLastRow() - 1, 1).getValues();
    for (let i = sumNames.length - 1; i >= 0; i--) {
      if (String(sumNames[i][0]).trim() === name) {
        shPplSum.deleteRow(i + 2);
      }
    }
  }

  // Update or remove in دليل الأشخاص
  if (shDir && shDir.getLastRow() >= 2) {
    const dirRows = shDir.getRange(2, 1, shDir.getLastRow() - 1, 4).getValues();
    for (let i = dirRows.length - 1; i >= 0; i--) {
      if (String(dirRows[i][0]).trim() === name) {
        if (hasRows && !deleteHistory) {
          shDir.getRange(i + 2, 3).setValue('محذوف');
        } else {
          shDir.deleteRow(i + 2);
        }
      }
    }
  }

  SpreadsheetApp.flush();
  invalidateAppCache_();
  return { ok: true, deletedPerson: name, deletedHistory: Boolean(deleteHistory), freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin)) };
}

// =====================================================================
// أرشيف الأجنبي التاريخي + مزامنة الرصيد الأجنبي من آخر صف تلقائياً
// =====================================================================

function toAsciiDigitsLocal_(str) {
  return String(str || '').replace(/[٠-٩]/g, (d) => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)]);
}

function estimateVisualLinesForSheet_(txt, charsPerLine) {
  const parts = String(txt || '').split(/\r?\n/);
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const lineLen = parts[i].trim().length;
    total += Math.max(1, Math.ceil(lineLen / Math.max(10, charsPerLine)));
  }
  return Math.max(1, total);
}

function parseForeignArchiveRow_(rawRow) {
  const dt = normalizeDateStr_(rawRow[0]);
  const rawAmount = rawRow[1] === null || rawRow[1] === undefined ? '' : rawRow[1];
  const category = String(rawRow[2] || '').trim();
  const workText = String(rawRow[3] || '').trim();
  const handText = String(rawRow[4] || '').trim();

  let workPendingSar = null;
  const workAscii = toAsciiDigitsLocal_(workText);
  const mWork = workAscii.match(/باقي[^0-9]*([\d,]+(?:\.\d+)?)/);
  if (mWork) {
    const val = Number(mWork[1].replace(/,/g, ''));
    if (!isNaN(val)) workPendingSar = val;
  }

  let usd = null;
  let sar = null;
  let eur = null;
  let gold24k = null;
  let gold21k = null;
  const handLines = handText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < handLines.length; i++) {
    const lineAscii = toAsciiDigitsLocal_(handLines[i]);
    let m = lineAscii.match(/^([\d,]+(?:\.\d+)?)\s*(?:دولار|usd(?=\s|$|[\(\)،,]))/i);
    if (m && usd === null) {
      usd = Number(m[1].replace(/,/g, ''));
      continue;
    }
    m = lineAscii.match(/^([\d,]+(?:\.\d+)?)\s*(?:ريال|sar(?=\s|$|[\(\)،,]))/i);
    if (m && sar === null) {
      sar = Number(m[1].replace(/,/g, ''));
      continue;
    }
    m = lineAscii.match(/^([\d,]+(?:\.\d+)?)\s*(?:يورو|eur(?=\s|$|[\(\)،,]))/i);
    if (m && eur === null) {
      eur = Number(m[1].replace(/,/g, ''));
      continue;
    }
    m = lineAscii.match(/^([\d,]+(?:\.\d+)?)\s*(?:جرام\s*(?:ذهب|دهب)?\s*عيار\s*21|(?:ذهب|دهب)\s*عيار\s*21|عيار\s*21|g21(?=\s|$|[\(\)،,]))/i);
    if (m && gold21k === null) {
      gold21k = Number(m[1].replace(/,/g, ''));
      continue;
    }
    m = lineAscii.match(/^([\d,]+(?:\.\d+)?)\s*(?:جرام(?:\s*(?:ذهب|دهب|سبايك\s*(?:ذهب|دهب))?)?|دهب|ذهب|g(?=\s|$|[\(\)،,]))/i);
    if (m && gold24k === null) {
      gold24k = Number(m[1].replace(/,/g, ''));
    }
  }

  return {
    date: dt,
    rawAmount: typeof rawAmount === 'number' ? rawAmount : String(rawAmount).trim(),
    category: category,
    workText: workText,
    handText: handText,
    workPendingSar: workPendingSar,
    workLines: workText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
    handLines: handLines,
    parsedBalances: {
      usd: usd,
      sar: sar,
      eur: eur,
      gold24k: gold24k,
      gold21k: gold21k
    }
  };
}

function readForeignArchiveData_(ss) {
  const shArch = ss.getSheetByName(SHEET_NAMES.ARCHIVE_FOREIGN);
  if (!shArch || shArch.getLastRow() < 2) {
    return { lastRow: null, rows: [] };
  }
  const vals = shArch.getRange(2, 1, shArch.getLastRow() - 1, 5).getValues();
  const rows = [];
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i];
    if (!r[0] && !r[1] && !r[2] && !r[3] && !r[4]) continue;
    rows.push(parseForeignArchiveRow_(r));
  }
  return {
    lastRow: rows.length ? rows[rows.length - 1] : null,
    rows: rows
  };
}

function formatForeignArchiveSheet_(shArch, rows) {
  if (!shArch) return;
  shArch.clear();
  shArch.setRightToLeft(true);
  shArch.setFrozenRows(1);

  const headers = [[
    'التاريخ',
    'المبلغ المستلم / المصروف',
    'التصنيف / المصدر',
    'باقي الشغل (مستحقات مؤشرات المتبقية)',
    'الرصيد الأجنبي والذهب الفعلي (وما صُرف منها)'
  ]];
  shArch.getRange(1, 1, 1, 5).setValues(headers)
    .setFontWeight('bold')
    .setFontSize(11)
    .setBackground('#1e3a5f')
    .setFontColor('#ffffff')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setWrap(true);
  shArch.setRowHeight(1, 38);

  if (rows && rows.length > 0) {
    const dataMatrix = rows.map((r) => [r[0], r[1], r[2], r[3], r[4]]);
    const dataRange = shArch.getRange(2, 1, dataMatrix.length, 5);
    dataRange.setValues(dataMatrix)
      .setFontSize(10)
      .setVerticalAlignment('top')
      .setWrap(true)
      .setBorder(true, true, true, true, true, true, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);

    shArch.getRange(2, 1, dataMatrix.length, 1).setNumberFormat('yyyy-mm-dd').setHorizontalAlignment('center');
    shArch.getRange(2, 2, dataMatrix.length, 1).setNumberFormat('#,##0.##').setHorizontalAlignment('center');
    shArch.getRange(2, 3, dataMatrix.length, 3).setHorizontalAlignment('right');

    const bgs = dataMatrix.map((_, idx) => {
      const isLast = idx === dataMatrix.length - 1;
      const bg = isLast ? '#ecfdf5' : (idx % 2 === 1 ? '#f8fafc' : '#ffffff');
      return [bg, bg, bg, bg, bg];
    });
    dataRange.setBackgrounds(bgs);

    const lastExcelRow = dataMatrix.length + 1;
    shArch.getRange(lastExcelRow, 1, 1, 5)
      .setFontWeight('bold')
      .setFontColor('#065f46')
      .setBorder(true, true, true, true, true, true, '#10b981', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);

    for (let i = 0; i < dataMatrix.length; i++) {
      const row = dataMatrix[i];
      const maxLines = Math.max(
        estimateVisualLinesForSheet_(row[2], 20),
        estimateVisualLinesForSheet_(row[3], 44),
        estimateVisualLinesForSheet_(row[4], 54)
      );
      shArch.setRowHeight(i + 2, Math.min(360, Math.max(28, maxLines * 20 + 14)));
    }
  }

  shArch.setColumnWidth(1, 115);
  shArch.setColumnWidth(2, 145);
  shArch.setColumnWidth(3, 195);
  shArch.setColumnWidth(4, 410);
  shArch.setColumnWidth(5, 520);
}

function syncOpeningBalancesFromArchiveLastRow_(ss, resetLegacyCutoffDate, skipRateLookup) {
  const archive = readForeignArchiveData_(ss);
  const last = archive.lastRow;
  if (!last || !last.parsedBalances) return null;

  const shFx = ss.getSheetByName(SHEET_NAMES.WALLETS);
  if (!shFx) return null;

  const pb = last.parsedBalances;
  const targets = [
    { cur: 'USD', val: pb.usd, label: 'رصيد الدولار الموثق من آخر صف بأرشيف الأجنبي', fallbackRate: 50.88 },
    { cur: 'SAR', val: pb.sar, label: 'رصيد الريال الموثق من آخر صف بأرشيف الأجنبي', fallbackRate: 13.57 },
    { cur: 'EUR', val: pb.eur, label: 'رصيد اليورو الموثق من آخر صف بأرشيف الأجنبي', fallbackRate: 57.5 },
    { cur: 'GOLD_24K', val: pb.gold24k, label: 'رصيد الذهب عيار 24 الموثق من آخر صف بأرشيف الأجنبي', fallbackRate: 7537.55 },
    { cur: 'GOLD_21K', val: pb.gold21k, label: 'رصيد الذهب عيار 21 الموثق من آخر صف بأرشيف الأجنبي', fallbackRate: 6595.0 }
  ].filter((t) => t.val !== null && t.val !== undefined && !isNaN(t.val));

  const foundRowIdx = {};
  const existing = shFx.getLastRow() >= 2 ? shFx.getRange(2, 1, shFx.getLastRow() - 1, 12).getValues() : [];

  for (let i = 0; i < existing.length; i++) {
    const r = existing[i];
    const cur = String(r[3] || '').trim();
    const op = String(r[2] || '').trim();
    const cycle = String(r[10] || '').trim();
    const dt = normalizeDateStr_(r[1]);

    if (op.indexOf('رصيد افتتاحي') === 0 && (cur === 'USD' || cur === 'SAR' || cur === 'EUR' || cur === 'GOLD_24K' || cur === 'GOLD_21K')) {
      if (foundRowIdx[cur] === undefined || cycle.indexOf('نشط') === 0) {
        foundRowIdx[cur] = i + 2;
        continue;
      }
    }

    if (resetLegacyCutoffDate && cycle.indexOf('نشط') === 0 && dt <= resetLegacyCutoffDate) {
      shFx.getRange(i + 2, 11).setValue('أرشيف (شمله جرد آخر صف)');
    }
  }

  let nextFxNum = getNextIdNumber_(shFx, 'FX');
  targets.forEach((t) => {
    const startRx = t.cur === 'USD'
      ? /^[\d,.]+\s*(?:دولار|usd(?=\s|$|[\(\)،,]))/i
      : (t.cur === 'SAR'
        ? /^[\d,.]+\s*(?:ريال|sar(?=\s|$|[\(\)،,]))/i
        : (t.cur === 'EUR'
          ? /^[\d,.]+\s*(?:يورو|eur(?=\s|$|[\(\)،,]))/i
          : (t.cur === 'GOLD_21K'
            ? /^[\d,.]+\s*(?:جرام\s*(?:ذهب|دهب)?\s*عيار\s*21|(?:ذهب|دهب)\s*عيار\s*21|عيار\s*21|g21)/i
            : /^[\d,.]+\s*(?:جرام|دهب|ذهب|g(?=\s|$|[\(\)،,]))/i)));
    const broadRx = t.cur === 'USD' ? /دولار|usd/i : (t.cur === 'SAR' ? /ريال|sar/i : (t.cur === 'EUR' ? /يورو|eur/i : /دهب|ذهب|g\b/i));
    const matchedLine = (last.handLines || []).find((ln) => startRx.test(toAsciiDigitsLocal_(ln)))
      || (last.handLines || []).find((ln) => broadRx.test(toAsciiDigitsLocal_(ln)))
      || t.label;

    if (foundRowIdx[t.cur]) {
      const rowNum = foundRowIdx[t.cur];
      const curRate = Number(existing[rowNum - 2][5]) || 0;
      const curSrc = String(existing[rowNum - 2][7] || '').trim();
      let rate = curRate;
      let rateSrc = curSrc;
      if (!rate || rate <= 0) {
        if (skipRateLookup) {
          rate = t.fallbackRate;
          rateSrc = 'تقديري (تحديث تلقائي)';
        } else {
          const fetched = getRateForDate(t.cur, last.date);
          rate = fetched.rate;
          rateSrc = fetched.source;
        }
      }
      shFx.getRange(rowNum, 2, 1, 11).setValues([[
        last.date,
        'رصيد افتتاحي موثق (آخر صف بأرشيف الأجنبي)',
        t.cur,
        t.val,
        rate,
        `=IF(E${rowNum}="","",ROUND(E${rowNum}*F${rowNum},2))`,
        rateSrc,
        '',
        '',
        'نشط (بعد 2026-08-23)',
        matchedLine
      ]]);
      shFx.getRange(rowNum, 2).setNumberFormat('yyyy-mm-dd');
      shFx.getRange(rowNum, 5).setNumberFormat('#,##0.##');
      shFx.getRange(rowNum, 7).setNumberFormat('#,##0.00');
    } else {
      const rowNum = shFx.getLastRow() + 1;
      const fxId = padId_('FX', nextFxNum++);
      let rate = t.fallbackRate;
      let rateSrc = 'تقديري';
      if (!skipRateLookup) {
        const fetched = getRateForDate(t.cur, last.date);
        rate = fetched.rate;
        rateSrc = fetched.source;
      }
      shFx.getRange(rowNum, 1, 1, 12).setValues([[
        fxId,
        last.date,
        'رصيد افتتاحي موثق (آخر صف بأرشيف الأجنبي)',
        t.cur,
        t.val,
        rate,
        `=IF(E${rowNum}="","",ROUND(E${rowNum}*F${rowNum},2))`,
        rateSrc,
        '',
        '',
        'نشط (بعد 2026-08-23)',
        matchedLine
      ]]);
      shFx.getRange(rowNum, 2).setNumberFormat('yyyy-mm-dd');
      shFx.getRange(rowNum, 5).setNumberFormat('#,##0.##');
      shFx.getRange(rowNum, 7).setNumberFormat('#,##0.00');
    }
  });

  return last;
}

function ensureForeignArchiveRebuiltV2_(ss) {
  if (typeof CANONICAL_FOREIGN_ARCHIVE_ROWS_ === 'undefined') return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('FOREIGN_ARCHIVE_REBUILD_V2') === '1') return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    if (props.getProperty('FOREIGN_ARCHIVE_REBUILD_V2') === '1') return;
    let shArch = ss.getSheetByName(SHEET_NAMES.ARCHIVE_FOREIGN);
    if (!shArch) {
      shArch = ss.insertSheet(SHEET_NAMES.ARCHIVE_FOREIGN);
    }

    // Preserve any user-added rows dated after 2026-08-23 if present
    const extraUserRows = [];
    if (shArch.getLastRow() >= 2) {
      const existingRows = shArch.getRange(2, 1, shArch.getLastRow() - 1, 5).getValues();
      for (let i = 0; i < existingRows.length; i++) {
        const er = existingRows[i];
        const dt = normalizeDateStr_(er[0]);
        if (i >= CANONICAL_FOREIGN_ARCHIVE_ROWS_.length && dt > '2026-08-23' && (er[1] || er[2] || er[3] || er[4])) {
          extraUserRows.push([dt, er[1], String(er[2] || '').trim(), String(er[3] || '').trim(), String(er[4] || '').trim()]);
        }
      }
    }

    const finalRows = CANONICAL_FOREIGN_ARCHIVE_ROWS_.concat(extraUserRows);
    formatForeignArchiveSheet_(shArch, finalRows);
    syncOpeningBalancesFromArchiveLastRow_(ss, '2026-11-26', false);
    applyStealthSheetVisibility_(ss, isStealthVaultEnabled_());
    SpreadsheetApp.flush();
    invalidateAppCache_();
    props.setProperty('FOREIGN_ARCHIVE_REBUILD_V2', '1');
  } finally {
    lock.releaseLock();
  }
}

function syncForeignArchiveAndWalletsManually(vaultPin) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ss = getTargetSpreadsheet_();
    const shArch = ss.getSheetByName(SHEET_NAMES.ARCHIVE_FOREIGN);
    if (shArch && shArch.getLastRow() >= 2) {
      const vals = shArch.getRange(2, 1, shArch.getLastRow() - 1, 5).getValues();
      const cleaned = [];
      for (let i = 0; i < vals.length; i++) {
        const r = vals[i];
        if (!r[0] && !r[1] && !r[2] && !r[3] && !r[4]) continue;
        cleaned.push([normalizeDateStr_(r[0]), r[1], String(r[2] || '').trim(), String(r[3] || '').trim(), String(r[4] || '').trim()]);
      }
      if (cleaned.length > 0) formatForeignArchiveSheet_(shArch, cleaned);
    }
    const last = syncOpeningBalancesFromArchiveLastRow_(ss, getTodayCairoStr_(), false);
    applyStealthSheetVisibility_(ss, isStealthVaultEnabled_());
    SpreadsheetApp.flush();
    invalidateAppCache_();
    return {
      ok: true,
      lastRowDate: last ? last.date : '',
      message: 'تم إعادة تنسيق أرشيف الأجنبي ومزامنة الرصيد الافتتاحي من آخر صف بنجاح.',
      freshData: getDashboardAndAppData({}, isVaultAuthorized_(vaultPin))
    };
  } finally {
    lock.releaseLock();
  }
}
