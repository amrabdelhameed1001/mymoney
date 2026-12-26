/**
 * Code.gs
 * نقطة الدخول الرئيسية لتطبيق Google Apps Script Web App، وقائمة Google Sheets،
 * وواجهة JSON REST API الآمنة لتطبيق GitHub Pages.
 */

function doGet(e) {
  const params = (e && e.parameter) || {};
  const configuredToken = getWebApiToken_();
  const isAuthorized = Boolean(configuredToken && params.token === configuredToken);

  const tpl = HtmlService.createTemplateFromFile('Index');
  tpl.IS_TRUSTED_HOST = isAuthorized;
  tpl.HAS_CONFIGURED_TOKEN = Boolean(configuredToken);

  return tpl.evaluate()
    .setTitle('حساباتي الذكية — الإدخال الصوتي والداشبورد')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no');
}

/**
 * واجهة JSON REST API للتطبيق المستقل (GitHub Pages) باستخدام POST (text/plain لتجنب CORS preflight)
 */
function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const configuredToken = getWebApiToken_();

    if (!configuredToken) {
      return jsonOut_({
        ok: false,
        unauthorized: true,
        error: 'لم يتم تعيين رمز الدخول السري بعد. افتح Google Sheet ← قائمة حساباتي الذكية ← تعيين رمز الدخول.'
      });
    }
    if (String(body.token || '').trim() !== configuredToken) {
      return jsonOut_({ ok: false, unauthorized: true, error: 'رمز الدخول غير صحيح.' });
    }

    const action = String(body.action || '').trim();
    const args = Array.isArray(body.args) ? body.args : [];

    const handlers = {
      apiVerifyToken: () => ({ ok: true }),
      apiGetInitialData: () => apiGetInitialData(args[0], args[1]),
      apiParseVoiceText: () => apiParseVoiceText(args[0], args[1]),
      apiParseAudioBlob: () => apiParseAudioBlob(args[0], args[1]),
      apiParseReceiptImage: () => apiParseReceiptImage(args[0], args[1], args[2]),
      apiLookupRate: () => apiLookupRate(args[0], args[1]),
      apiSaveTransactions: () => apiSaveTransactions(args[0], args[1]),
      apiUpdateTransaction: () => apiUpdateTransaction(args[0], args[1], args[2]),
      apiDeleteTransaction: () => apiDeleteTransaction(args[0], args[1]),
      apiDeletePersonEntry: () => apiDeletePersonEntry(args[0], args[1]),
      apiSettlePerson: () => apiSettlePerson(args[0], args[1], args[2]),
      apiSetGeminiKey: () => apiSetGeminiKey(args[0]),
      apiBackfillRates: () => apiBackfillRates(args[0]),
      apiSyncWalletsFromArchive: () => apiSyncWalletsFromArchive(args[0]),
      apiUnlockVault: () => apiUnlockVault(args[0], args[1]),
      apiSetVaultPasscode: () => apiSetVaultPasscode(args[0], args[1]),
      apiSetStealthMode: () => apiSetStealthMode(args[0], args[1]),
      apiAddPerson: () => apiAddPerson(args[0], args[1], args[2]),
      apiDeletePerson: () => apiDeletePerson(args[0], args[1], args[2]),
      apiSavePersonPhone: () => apiSavePersonPhone(args[0], args[1]),
      apiSetWebToken: () => apiSetWebToken(args[0])
    };

    if (!handlers[action]) {
      return jsonOut_({ ok: false, error: `Unknown action: ${action}` });
    }
    return jsonOut_(handlers[action]());
  } catch (err) {
    return jsonOut_({ ok: false, error: err.message || String(err) });
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('💰 حساباتي الذكية')
    .addItem('🎙️ فتح منصة الإدخال الصوتي والداشبورد', 'openMainAppDialog')
    .addItem('📱 فتح في الشريط الجانبي', 'openMainAppSidebar')
    .addSeparator()
    .addItem('🔑 تعيين رمز الدخول لتطبيق GitHub Pages', 'menuSetWebToken')
    .addItem('🔐 تعيين رمز الخزنة السرية (العملات والذهب)', 'menuSetVaultPasscode')
    .addItem('👁️ تفعيل / إلغاء وضع الإخفاء (تراجع كامل)', 'menuToggleStealthVault')
    .addItem('🔄 تحديث أسعار الصرف المفقودة', 'menuBackfillRates')
    .addItem('💱 إعادة تنسيق أرشيف الأجنبي ومزامنة المحافظ', 'menuSyncForeignArchive')
    .addToUi();
}

function openMainAppDialog() {
  const tpl = HtmlService.createTemplateFromFile('Index');
  tpl.IS_TRUSTED_HOST = true;
  tpl.HAS_CONFIGURED_TOKEN = Boolean(getWebApiToken_());
  const html = tpl.evaluate().setWidth(1100).setHeight(740);
  SpreadsheetApp.getUi().showModalDialog(html, '💰 حساباتي الذكية');
}

function openMainAppSidebar() {
  const tpl = HtmlService.createTemplateFromFile('Index');
  tpl.IS_TRUSTED_HOST = true;
  tpl.HAS_CONFIGURED_TOKEN = Boolean(getWebApiToken_());
  const html = tpl.evaluate().setTitle('💰 حساباتي الذكية');
  SpreadsheetApp.getUi().showSidebar(html);
}

function onEdit(e) {
  invalidateAppCache_();
  try {
    if (e && e.range && e.range.getSheet().getName() === SHEET_NAMES.ARCHIVE_FOREIGN) {
      const sh = e.range.getSheet();
      if (e.range.getLastRow() >= sh.getLastRow()) {
        syncOpeningBalancesFromArchiveLastRow_(sh.getParent(), null, true);
      }
    }
  } catch (err) {}
}

function menuSetWebToken() {
  const ui = SpreadsheetApp.getUi();
  const cur = getWebApiToken_();
  const promptMsg = cur
    ? `الرمز الحالي مُعيّن (${cur.slice(0, 2)}***). أدخل رمزاً جديداً لتغييره، أو اتركه فارغاً للإبقاء عليه:`
    : 'أدخل رمز دخول سري (مثلاً كلمة مرور قوية أو رقم سري خاص بك) لاستخدامه عند فتح تطبيق GitHub Pages:';
  const res = ui.prompt('🔑 رمز الدخول السري للموبايل و GitHub Pages', promptMsg, ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim();
    if (val) {
      setWebApiToken(val);
      ui.alert('✅ تم حفظ رمز الدخول بنجاح في السحابة!');
    }
  }
}

function menuSetVaultPasscode() {
  const ui = SpreadsheetApp.getUi();
  const cur = getVaultPasscode_();
  const promptMsg = cur
    ? 'الرمز السري للخزنة مُعيّن حالياً. أدخل رمزاً جديداً (4 أحرف/أرقام على الأقل) لتغييره:'
    : 'أدخل الرمز السري الخاص بالخزنة المخفية (العملات والذهب) — 4 أحرف/أرقام على الأقل:';
  const res = ui.prompt('🔐 رمز الخزنة السرية للعملات والذهب', promptMsg, ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() === ui.Button.OK) {
    const val = res.getResponseText().trim();
    if (val.length >= 4) {
      setVaultPasscode_(val);
      ui.alert('✅ تم حفظ رمز الخزنة السرية بنجاح!');
    } else if (val.length > 0) {
      ui.alert('❌ الرمز يجب أن لا يقل عن 4 أحرف أو أرقام.');
    }
  }
}

function menuToggleStealthVault() {
  const ss = getTargetSpreadsheet_();
  const nextEnabled = !isStealthVaultEnabled_();
  setStealthVaultEnabled(nextEnabled);
  applyStealthSheetVisibility_(ss, nextEnabled);
  SpreadsheetApp.flush();
  invalidateAppCache_();
  SpreadsheetApp.getUi().alert(
    nextEnabled
      ? '🕵️ تم تفعيل وضع الإخفاء وإخفاء ورقتي «أرشيف الأجنبي» و«الأرصدة والعملات».'
      : '👁️ تم إلغاء وضع الإخفاء وإظهار ورقتي «أرشيف الأجنبي» و«الأرصدة والعملات» والتبويب للجميع.'
  );
}

function menuBackfillRates() {
  const res = backfillMissingRatesInSheet();
  SpreadsheetApp.getUi().alert(`تم فحص الأسعار وتحديث ${res.updated} معاملة من الإنترنت.`);
}

function menuSyncForeignArchive() {
  const res = syncForeignArchiveAndWalletsManually();
  SpreadsheetApp.getUi().alert(res.message || 'تمت مزامنة أرشيف الأجنبي والمحافظ بنجاح.');
}

// ===== Client RPC API (google.script.run & REST dispatch) =====

function apiGetInitialData(filters, vaultPin) {
  return getDashboardAndAppData(filters, isVaultAuthorized_(vaultPin));
}

function apiParseVoiceText(transcript, options) {
  return parseVoiceOrTextInput(transcript, options);
}

function apiParseAudioBlob(base64Audio, mimeType) {
  return parseAudioBlobWithGemini(base64Audio, mimeType);
}

function apiParseReceiptImage(base64Image, mimeType, mode) {
  return parseReceiptImageWithGemini(base64Image, mimeType, mode);
}

function apiLookupRate(currency, dateStr) {
  return getRateForDate(currency, dateStr);
}

function apiSaveTransactions(items, vaultPin) {
  return saveApprovedTransactions(items, vaultPin);
}

function apiUpdateTransaction(txId, updatedItem, vaultPin) {
  return updateTransactionById(txId, updatedItem, vaultPin);
}

function apiDeleteTransaction(txId, vaultPin) {
  return deleteTransactionById(txId, vaultPin);
}

function apiDeletePersonEntry(pId, vaultPin) {
  return deletePersonEntryById(pId, vaultPin);
}

function apiSettlePerson(personName, note, vaultPin) {
  return settlePersonBalance(personName, note, vaultPin);
}

function apiSetGeminiKey(key) {
  return setGeminiApiKey(key);
}

function apiBackfillRates(vaultPin) {
  return backfillMissingRatesInSheet(vaultPin);
}

function apiSyncWalletsFromArchive(vaultPin) {
  if (isStealthVaultEnabled_() && !isVaultAuthorized_(vaultPin)) {
    return { ok: false, unauthorizedVault: true, error: 'مطلوب فتح الخزنة السرية أولاً للمزامنة.' };
  }
  return syncForeignArchiveAndWalletsManually(vaultPin);
}

function apiUnlockVault(vaultPin, forceRefresh) {
  if (!isStealthVaultEnabled_()) {
    return {
      ok: true,
      vaultUnlocked: true,
      data: getDashboardAndAppData({ forceRefresh: Boolean(forceRefresh) }, true)
    };
  }
  const saved = getVaultPasscode_();
  if (!saved) {
    return { ok: false, needsSetup: true, error: 'لم يتم تعيين رمز للخزنة المخفية بعد.' };
  }
  if (String(vaultPin || '').trim() !== saved) {
    return { ok: false, unauthorizedVault: true, error: 'الرمز غير صحيح.' };
  }
  return {
    ok: true,
    vaultUnlocked: true,
    data: getDashboardAndAppData({ forceRefresh: Boolean(forceRefresh) }, true)
  };
}

function apiSetVaultPasscode(currentPin, newPin) {
  const saved = getVaultPasscode_();
  if (saved && String(currentPin || '').trim() !== saved) {
    return { ok: false, error: 'الرمز الحالي غير صحيح.' };
  }
  const cleanNew = String(newPin || '').trim();
  if (cleanNew.length < 4) {
    return { ok: false, error: 'يرجى إدخال رمز لا يقل عن 4 أحرف أو أرقام.' };
  }
  setVaultPasscode_(cleanNew);
  return {
    ok: true,
    hasVaultPasscode: true,
    vaultUnlocked: true,
    message: 'تم حفظ رمز المنطقة الخاصة بنجاح!',
    data: getDashboardAndAppData({}, true)
  };
}

function apiSetStealthMode(enabled, vaultPin) {
  const saved = getVaultPasscode_();
  if (!enabled && saved && String(vaultPin || '').trim() !== saved) {
    return { ok: false, error: 'مطلوب رمز المنطقة الخاصة لتعطيل وضع الإخفاء.' };
  }
  const ss = getTargetSpreadsheet_();
  setStealthVaultEnabled(Boolean(enabled));
  applyStealthSheetVisibility_(ss, Boolean(enabled));
  SpreadsheetApp.flush();
  invalidateAppCache_();
  const includeVault = !enabled || isVaultAuthorized_(vaultPin);
  return {
    ok: true,
    stealthEnabled: Boolean(enabled),
    message: enabled
      ? 'تم تفعيل وضع الإخفاء الكامل وإخفاء أوراق الأجنبي والأرصدة في الشيت.'
      : 'تم التراجع عن الإخفاء وإظهار العملات والذهب وأوراق الشيت بالكامل.',
    freshData: getDashboardAndAppData({}, includeVault)
  };
}

function apiAddPerson(personName, phone, vaultPin) {
  return addPersonToDirectory(personName, phone, vaultPin);
}

function apiDeletePerson(personName, deleteHistory, vaultPin) {
  return deletePersonFromDirectory(personName, deleteHistory, vaultPin);
}

function apiSavePersonPhone(personName, phone) {
  return savePersonPhone(personName, phone);
}

function apiSetWebToken(token) {
  return setWebApiToken(token);
}
