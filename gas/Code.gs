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
      apiGetInitialData: () => apiGetInitialData(args[0]),
      apiParseVoiceText: () => apiParseVoiceText(args[0], args[1]),
      apiParseAudioBlob: () => apiParseAudioBlob(args[0], args[1]),
      apiParseReceiptImage: () => apiParseReceiptImage(args[0], args[1], args[2]),
      apiLookupRate: () => apiLookupRate(args[0], args[1]),
      apiSaveTransactions: () => apiSaveTransactions(args[0]),
      apiUpdateTransaction: () => apiUpdateTransaction(args[0], args[1]),
      apiDeleteTransaction: () => apiDeleteTransaction(args[0]),
      apiDeletePersonEntry: () => apiDeletePersonEntry(args[0]),
      apiSettlePerson: () => apiSettlePerson(args[0], args[1]),
      apiSetGeminiKey: () => apiSetGeminiKey(args[0]),
      apiBackfillRates: () => apiBackfillRates(),
      apiSyncWalletsFromArchive: () => apiSyncWalletsFromArchive(),
      apiAddPerson: () => apiAddPerson(args[0], args[1]),
      apiDeletePerson: () => apiDeletePerson(args[0], args[1]),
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

function menuBackfillRates() {
  const res = backfillMissingRatesInSheet();
  SpreadsheetApp.getUi().alert(`تم فحص الأسعار وتحديث ${res.updated} معاملة من الإنترنت.`);
}

function menuSyncForeignArchive() {
  const res = syncForeignArchiveAndWalletsManually();
  SpreadsheetApp.getUi().alert(res.message || 'تمت مزامنة أرشيف الأجنبي والمحافظ بنجاح.');
}

// ===== Client RPC API (google.script.run & REST dispatch) =====

function apiGetInitialData(filters) {
  return getDashboardAndAppData(filters);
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

function apiSaveTransactions(items) {
  return saveApprovedTransactions(items);
}

function apiUpdateTransaction(txId, updatedItem) {
  return updateTransactionById(txId, updatedItem);
}

function apiDeleteTransaction(txId) {
  return deleteTransactionById(txId);
}

function apiDeletePersonEntry(pId) {
  return deletePersonEntryById(pId);
}

function apiSettlePerson(personName, note) {
  return settlePersonBalance(personName, note);
}

function apiSetGeminiKey(key) {
  return setGeminiApiKey(key);
}

function apiBackfillRates() {
  return backfillMissingRatesInSheet();
}

function apiSyncWalletsFromArchive() {
  return syncForeignArchiveAndWalletsManually();
}

function apiAddPerson(personName, phone) {
  return addPersonToDirectory(personName, phone);
}

function apiDeletePerson(personName, deleteHistory) {
  return deletePersonFromDirectory(personName, deleteHistory);
}

function apiSavePersonPhone(personName, phone) {
  return savePersonPhone(personName, phone);
}

function apiSetWebToken(token) {
  return setWebApiToken(token);
}
