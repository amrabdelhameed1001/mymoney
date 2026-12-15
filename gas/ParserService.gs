/**
 * ParserService.gs
 * المحرك الذكي لتحليل الكلام بالعامية المصرية (صوت أو نص) وتحويله إلى معاملات مهيكلة
 * قابلة للمراجعة والتعديل قبل الحفظ.
 * يدعم:
 *  1) التحليل الذكي المدمج (يعمل فوراً بدون أي API Key، متعلم من بيانات الشيت التاريخية)
 *  2) التحليل عبر Gemini API (اختياري عند حفظ مفتاح في الإعدادات — يدعم النص والصوت المسجل مباشرة)
 */

/**
 * نقطة الدخول الرئيسية للواجهة: تحليل نص صوتي أو مكتوب
 * @param {string} transcript
 * @param {Object} options - { todayStr?: 'YYYY-MM-DD', learnedRules?: Array }
 */
function parseVoiceOrTextInput(transcript, options) {
  const text = String(transcript || '').trim();
  const opts = options || {};
  const todayStr = opts.todayStr || getTodayCairoStrSafe_();

  if (!text) {
    return { ok: false, error: 'من فضلك سجّل صوتك أو اكتب الجملة أولاً.', items: [], engine: 'none' };
  }

  // Try Gemini first if user configured a GEMINI_API_KEY in cloud ScriptProperties
  const apiKey = typeof getGeminiApiKey_ === 'function' ? getGeminiApiKey_() : '';
  if (apiKey && !opts.forceLocal) {
    const aiRes = parseWithGeminiText_(text, todayStr, apiKey, opts.learnedRules);
    if (aiRes && aiRes.items && aiRes.items.length > 0) {
      return enrichDraftItemsWithRates_({
        ok: true,
        transcript: text,
        engine: `Gemini AI (${aiRes.model || 'Flash'}) + قواعد الشيت`,
        items: aiRes.items
      });
    }
  }

  // Fallback / Zero-Config Built-in Smart Egyptian Arabic Parser
  const learnedRules = opts.learnedRules || (typeof loadLearnedRulesSafe_ === 'function' ? loadLearnedRulesSafe_() : []);
  const items = parseLocallyEgyptianArabic_(text, todayStr, learnedRules);

  return enrichDraftItemsWithRates_({
    ok: true,
    transcript: text,
    engine: 'المحرك الذكي المدمج',
    items: items
  });
}

function tryGeminiModel_(modelName, apiKey, payload) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  return UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
}

function isRetriableGeminiStatus_(code) {
  return code === 404 || code === 429 || code === 500 || code === 502 || code === 503;
}

/**
 * استدعاء Gemini API مع اكتشاف تلقائي لأفضل موديل متاح والانتقال لموديل بديل عند الضغط (503 / 429)
 */
function callGeminiGenerateContent_(apiKey, payload) {
  const cache = typeof CacheService !== 'undefined' ? CacheService.getScriptCache() : null;
  const cachedModel = cache ? cache.get('GEMINI_ACTIVE_MODEL') : null;
  const tried = {};
  const seedCandidates = [];
  if (cachedModel) seedCandidates.push(cachedModel);
  ['gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-4-hydrogen'].forEach((m) => {
    if (seedCandidates.indexOf(m) < 0) seedCandidates.push(m);
  });

  let lastRes = null;
  for (let i = 0; i < seedCandidates.length; i++) {
    const model = seedCandidates[i];
    tried[model] = true;
    const res = tryGeminiModel_(model, apiKey, payload);
    const code = res.getResponseCode();
    if (code === 200) {
      if (cache) cache.put('GEMINI_ACTIVE_MODEL', model, 21600);
      return { ok: true, model: model, body: JSON.parse(res.getContentText()) };
    }
    lastRes = res;
    if (cache && model === cachedModel) {
      cache.remove('GEMINI_ACTIVE_MODEL');
    }
    if (!isRetriableGeminiStatus_(code)) {
      return { ok: false, code: code, detail: res.getContentText().slice(0, 220) };
    }
  }

  // Dynamically discover all active generateContent models on this API key and try up to 5
  try {
    const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const listRes = UrlFetchApp.fetch(listUrl, { muteHttpExceptions: true });
    if (listRes.getResponseCode() === 200) {
      const models = (JSON.parse(listRes.getContentText()).models || [])
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.indexOf('generateContent') >= 0)
        .map((m) => String(m.name || '').replace(/^models\//, ''))
        .filter((name, idx, arr) =>
          name &&
          arr.indexOf(name) === idx &&
          !/tts|image|embedding|aqa|robotics|veo|lyria|gemma/i.test(name)
        );

      // Score: stable flash models first, then other flash/hydrogen, avoid preview unless needed
      const scoreModel = (name) => {
        let sc = 0;
        if (/flash/i.test(name)) sc += 50;
        if (/hydrogen/i.test(name)) sc += 45;
        if (/lite/i.test(name)) sc += 10;
        if (!/preview|exp|latest/i.test(name)) sc += 30;
        if (/2\.5|3\.|4\./.test(name)) sc += 15;
        return sc;
      };
      models.sort((a, b) => scoreModel(b) - scoreModel(a) || b.localeCompare(a));

      let attempts = 0;
      for (let i = 0; i < models.length && attempts < 5; i++) {
        const cleanName = models[i];
        if (tried[cleanName]) continue;
        tried[cleanName] = true;
        attempts++;
        const retryRes = tryGeminiModel_(cleanName, apiKey, payload);
        const rCode = retryRes.getResponseCode();
        if (rCode === 200) {
          if (cache) cache.put('GEMINI_ACTIVE_MODEL', cleanName, 21600);
          return { ok: true, model: cleanName, body: JSON.parse(retryRes.getContentText()) };
        }
        lastRes = retryRes;
        if (!isRetriableGeminiStatus_(rCode)) {
          return { ok: false, code: rCode, detail: retryRes.getContentText().slice(0, 220) };
        }
      }
    }
  } catch (e) {}

  // Final brief backoff retry on first stable candidate if 503 transient spike
  if (lastRes && (lastRes.getResponseCode() === 503 || lastRes.getResponseCode() === 429)) {
    Utilities.sleep(900);
    const finalTry = tryGeminiModel_(seedCandidates[0], apiKey, payload);
    if (finalTry.getResponseCode() === 200) {
      return { ok: true, model: seedCandidates[0], body: JSON.parse(finalTry.getContentText()) };
    }
    lastRes = finalTry;
  }

  return {
    ok: false,
    code: lastRes ? lastRes.getResponseCode() : 503,
    detail: lastRes ? lastRes.getContentText().slice(0, 220) : ''
  };
}

/**
 * دالة مشتركة لإرسال وسائط متعددة (صوت مسجل أو صورة فاتورة) إلى Gemini Multimodal API
 */
function callGeminiMultimodalParse_(base64Data, cleanMime, instruction, todayOverride, fallbackTranscript, engineTag, missingKeyMsg, errPrefix) {
  const apiKey = typeof getGeminiApiKey_ === 'function' ? getGeminiApiKey_() : '';
  if (!apiKey) {
    return { ok: false, error: missingKeyMsg };
  }
  if (!base64Data || String(base64Data).length < 16) {
    return { ok: false, error: 'الملف المرفق فارغ أو غير صالح.' };
  }
  if (String(base64Data).length > 8500000) {
    return { ok: false, error: 'حجم الملف كبير جداً — يرجى اختيار ملف أصغر.' };
  }

  const todayStr = todayOverride || getTodayCairoStrSafe_();
  const learnedRules = typeof loadLearnedRulesSafe_ === 'function' ? loadLearnedRulesSafe_() : [];
  const prompt = buildGeminiSystemPrompt_(todayStr, learnedRules) + '\n' + instruction;

  const payload = {
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: cleanMime,
              data: base64Data
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json'
    }
  };

  try {
    const apiRes = callGeminiGenerateContent_(apiKey, payload);
    if (!apiRes.ok) {
      return { ok: false, error: `${errPrefix} (HTTP ${apiRes.code}): ${apiRes.detail || ''}` };
    }
    const raw = apiRes.body;
    const txt = raw?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(stripJsonFence_(txt));
    const items = normalizeGeminiItems_(parsed.items || [], todayStr);
    return enrichDraftItemsWithRates_({
      ok: true,
      transcript: parsed.transcript || fallbackTranscript,
      engine: `${engineTag} (${apiRes.model})`,
      items: items
    });
  } catch (e) {
    return { ok: false, error: `${errPrefix}: ${e.message}` };
  }
}

/**
 * تحليل تسجيل صوتي مباشر (Audio Blob Base64) عبر Gemini Multimodal API
 */
function parseAudioBlobWithGemini(base64Audio, mimeType, todayOverride) {
  const cleanMime = String(mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm';
  const instruction =
    'استمع للتسجيل الصوتي المرفق باللهجة المصرية، استخرج النص المنطوق في حقل "transcript" ثم استخرج المعاملات في مصفوفة "items" بصيغة JSON فقط.';
  return callGeminiMultimodalParse_(
    base64Audio,
    cleanMime,
    instruction,
    todayOverride,
    '(تسجيل صوتي)',
    'Gemini AI',
    'ميزة إرسال ملف الصوت المسجل تتطلب إضافة Gemini API Key في الإعدادات، أو استخدم الميكروفون الفوري المجاني.',
    'تعذر تحليل الصوت عبر Gemini'
  );
}

/**
 * تحليل صورة فاتورة أو إيصال تحويل (Base64) عبر Gemini Vision API
 */
function parseReceiptImageWithGemini(base64Image, mimeType, mode, todayOverride) {
  const cleanMime = String(mimeType || 'image/jpeg').split(';')[0].trim() || 'image/jpeg';
  const isSummary = String(mode || 'detailed').trim() === 'summary';
  const instruction = isSummary
    ? 'اقرأ صورة الفاتورة أو الإيصال أو إيصال التحويل المرفق بدقة (عربي أو إنجليزي): اجمع الإجمالي النهائي المدفوع بعد الخصم والضريبة في بند واحد فقط (1 item) باسم المتجر أو الجهة في حقل "item"، واختصر أبرز المشتريات داخل "notes"، واستخرج التاريخ المطبوع عليها بصيغة YYYY-MM-DD إن وُجد (أو استخدم تاريخ اليوم)، والعملة الفعلية (EGP/SAR/USD/EUR). إذا كان إيصال تحويل لشخص معروف مثل الحاج أو أحمد فضعه كمعاملة أشخاص/مصروف. ضع اسم المتجر والإجمالي في حقل "transcript" وأرجع كائن JSON فقط.'
    : 'اقرأ صورة الفاتورة أو الإيصال أو إيصال التحويل المرفق بدقة (عربي أو إنجليزي): استخرج التاريخ المطبوع عليها بصيغة YYYY-MM-DD إن وُجد (أو استخدم تاريخ اليوم)، والعملة الفعلية (EGP/SAR/USD/EUR). إذا كانت فاتورة مشتريات بها أصناف واضحة فاستخرج كل صنف كبند مستقل في مصفوفة "items" وصنّفه حسب التصنيفات المعتمدة وضع اسم المتجر في "notes" (مع مراعاة صافي السعر بعد الخصم أو الضريبة بحيث يطابق المدفوع)، وإذا كان إيصال تحويل بنكي/إنستاباي أو محفظة لشخص معروف مثل الحاج أو أحمد فضعه كمعاملة أشخاص/مصروف باسم الشخص. ضع ملخص اسم المتجر والإجمالي في حقل "transcript" وأرجع كائن JSON فقط.';

  return callGeminiMultimodalParse_(
    base64Image,
    cleanMime,
    instruction,
    todayOverride,
    '(صورة فاتورة)',
    'Gemini Vision',
    'تحليل صور الفواتير يتطلب إضافة Gemini API Key مجاني في الإعدادات.',
    'تعذر تحليل صورة الفاتورة عبر Gemini'
  );
}

function parseWithGeminiText_(text, todayStr, apiKey, learnedRules) {
  try {
    const rules = learnedRules || (typeof loadLearnedRulesSafe_ === 'function' ? loadLearnedRulesSafe_() : []);
    const prompt = buildGeminiSystemPrompt_(todayStr, rules) + `\nالنص من المستخدم: "${text}"`;
    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    };
    const apiRes = callGeminiGenerateContent_(apiKey, payload);
    if (!apiRes.ok) return null;
    const raw = apiRes.body;
    const txt = raw?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(stripJsonFence_(txt));
    return {
      model: apiRes.model,
      items: normalizeGeminiItems_(parsed.items || [], todayStr)
    };
  } catch (e) {
    return null;
  }
}

function buildGeminiSystemPrompt_(todayStr, learnedRules) {
  const sampleRules = (learnedRules || [])
    .slice(0, 45)
    .map((r) => `${r.keyword} -> ${r.category}`)
    .join(' | ');

  return `أنت مساعد مالي ذكي تفهم اللهجة المصرية وتنظم حسابات "عمرو".
تاريخ اليوم بتوقيت القاهرة هو: ${todayStr}.
التصنيفات المعتمدة فقط: ${UNIFIED_CATEGORIES.join('، ')}.
العملات المعتمدة فقط: EGP (جنيه)، USD (دولار)، SAR (ريال)، EUR (يورو)، GOLD_24K (ذهب سبيكة/عيار 24)، GOLD_21K (ذهب عيار 21).
الأنواع المعتمدة فقط: مصروف، إيراد، أشخاص، تغيير عملة، ذهب واستثمار.
الأشخاص المعروفين: ${KNOWN_PEOPLE.join('، ')}.
أمثلة من تصنيفات عمرو السابقة: ${sampleRules}.

القواعد:
1. إذا لم يُذكر التاريخ، استخدم تاريخ اليوم (${todayStr}). "إمبارح"=أمس، "أول إمبارح"=قبل يومين.
2. إذا ذكر عدة بنود في جملة واحدة (مثل "500 فواكه و200 مواصلات"), استخرج كل بند كعنصر مستقل في "items".
3. في معاملات الأشخاص: "أخدت من فلان" أو "فلان دفع عني" -> personDirection: "${PERSON_DIRECTIONS.I_OWE}". "اديت لفلان" أو "سلفت فلان" -> personDirection: "${PERSON_DIRECTIONS.OWED_TO_ME}".
   إذا قال "الحاج دفع عني 1000 جنيه كورس" -> ضع type="مصروف" و category="تعليم وكورسات" و linkToPersonDebt=true و person="الحاج" و personDirection="${PERSON_DIRECTIONS.I_OWE}".
4. في تغيير العملة مثل "غيرت 500 ريال بـ 7200 جنيه" -> type="تغيير عملة", amount=500, currency="SAR", counterCurrency="EGP", counterAmount=7200, customRate=14.4.
5. أرجع كائن JSON بهذا الشكل فقط:
{
  "transcript": "...",
  "items": [
    {
      "type": "مصروف",
      "item": "فواكه",
      "category": "فاكهة",
      "amount": 500,
      "currency": "EGP",
      "date": "${todayStr}",
      "person": "",
      "personDirection": "",
      "linkToPersonDebt": false,
      "counterCurrency": "",
      "counterAmount": null,
      "customRate": null,
      "notes": ""
    }
  ]
}`;
}

function normalizeGeminiItems_(items, todayStr) {
  return (items || []).map((it) => ({
    type: TX_TYPES.indexOf(it.type) >= 0 ? it.type : 'مصروف',
    item: String(it.item || '').trim() || 'بند غير محدد',
    category: UNIFIED_CATEGORIES.indexOf(it.category) >= 0 ? it.category : 'أخرى',
    amount: Math.abs(Number(it.amount) || 0),
    currency: CURRENCY_META[it.currency] ? it.currency : 'EGP',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(it.date || '')) ? it.date : todayStr,
    person: String(it.person || '').trim(),
    personDirection: String(it.personDirection || '').trim(),
    linkToPersonDebt: Boolean(it.linkToPersonDebt),
    counterCurrency: String(it.counterCurrency || '').trim(),
    counterAmount: it.counterAmount ? Number(it.counterAmount) : null,
    customRate: it.customRate ? Number(it.customRate) : null,
    notes: String(it.notes || '').trim(),
    rememberRule: false
  }));
}

function stripJsonFence_(str) {
  return String(str || '')
    .replace(/^\s*```json\s*/i, '')
    .replace(/^\s*```\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

// =====================================================================
// المحرك الذكي المدمج (يعمل محلياً في المتصفح والسيرفر في أقل من 3 مللي ثانية)
// =====================================================================
// === BEGIN SHARED CLIENT PARSER ===
function parseLocallyEgyptianArabic_(rawText, todayStr, learnedRules) {
  const normalized = normalizeArabicDigitsAndText_(rawText);
  const globalDate = extractDateFromArabic_(normalized, todayStr);
  const globalPerson = extractPersonFromArabic_(normalized);

  // Split multi-transaction clauses ONLY when segments contain distinct numeric amounts
  // (excluding compound numbers like "ألفين وخمسمية" or currency exchange "بـ 7200")
  const clauses = splitMultiTransactionClauses_(normalized);

  // Inherit verb intent across clauses (e.g. "صرفت 500 فواكه و200 مواصلات")
  const rootIntent = detectIntentAndDirection_(normalized, globalPerson);

  return clauses.map((clause) => {
    const clauseDate = hasExplicitDateHint_(clause)
      ? extractDateFromArabic_(clause, todayStr)
      : globalDate;

    const clausePerson = extractPersonFromArabic_(clause) || (clauses.length === 1 ? globalPerson : '');
    const intent = detectIntentAndDirection_(clause, clausePerson, rootIntent);
    const parsedNums = extractAmountAndCurrency_(clause, intent.type);

    const cleanItem = extractCleanItemTitle_(clause, clausePerson, intent.type);
    const match = classifyItem_(cleanItem, clause, intent.type, clausePerson, learnedRules);

    let finalType = intent.type;
    if (match.overrideType && intent.isDefault) {
      finalType = match.overrideType;
    }

    let finalCurrency = parsedNums.currency;
    if (!parsedNums.currencyExplicit && match.defaultCurrency) {
      finalCurrency = match.defaultCurrency;
    }

    let customRate = parsedNums.customRate || null;
    if (finalType === 'تغيير عملة' && parsedNums.counterAmount && parsedNums.amount > 0) {
      customRate = Math.round((parsedNums.counterAmount / parsedNums.amount) * 10000) / 10000;
    } else if (finalType === 'ذهب واستثمار' && parsedNums.counterAmount && parsedNums.amount > 0) {
      customRate = Math.round((parsedNums.counterAmount / parsedNums.amount) * 100) / 100;
    }

    return {
      type: finalType,
      item: cleanItem || match.fallbackTitle || clause.trim(),
      category: finalType === 'أشخاص' ? 'حسابات أشخاص' : match.category,
      amount: parsedNums.amount,
      currency: finalCurrency,
      date: clauseDate,
      person: clausePerson,
      personDirection: intent.personDirection,
      linkToPersonDebt: intent.linkToPersonDebt,
      counterCurrency: parsedNums.counterCurrency || '',
      counterAmount: parsedNums.counterAmount || null,
      customRate: customRate,
      notes: '',
      rememberRule: match.category === 'أخرى'
    };
  });
}

function normalizeArabicDigitsAndText_(str) {
  const arabicIndic = '٠١٢٣٤٥٦٧٨٩';
  const easternIndic = '۰۱۲۳۴۵۶۷۸۹';
  let out = String(str || '');
  for (let i = 0; i < 10; i++) {
    out = out.split(arabicIndic[i]).join(String(i)).split(easternIndic[i]).join(String(i));
  }
  return out
    .replace(/\u0640/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ة')
    .replace(/ى/g, 'ي')
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1')
    .replace(/[\r\n،,]+/g, ' ، ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasExplicitDateHint_(text) {
  return /(النهاردة|النهارده|اليوم|امبارح|أمس|امس|اول امبارح|من يومين|من \d+|الاسبوع اللي فات|يوم \d+|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})/.test(
    text
  );
}

function extractDateFromArabic_(text, todayStr) {
  if (/(\d{4}-\d{2}-\d{2})/.test(text)) {
    const m = text.match(/(\d{4}-\d{2}-\d{2})/);
    return m[1];
  }
  const slashM = text.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (slashM) {
    const day = Number(slashM[1]);
    const month = Number(slashM[2]);
    let year = Number(todayStr.slice(0, 4));
    if (slashM[3]) {
      year = Number(slashM[3].length === 2 ? '20' + slashM[3] : slashM[3]);
    }
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  if (/اول امبارح/.test(text)) return shiftDateSafe_(todayStr, -2);
  if (/(امبارح|امس)/.test(text)) return shiftDateSafe_(todayStr, -1);
  if (/(النهاردة|النهارده|اليوم)/.test(text)) return todayStr;
  if (/من يومين/.test(text)) return shiftDateSafe_(todayStr, -2);
  if (/من تلات ايام|من ثلاث ايام|من 3 ايام/.test(text)) return shiftDateSafe_(todayStr, -3);
  const agoM = text.match(/من\s*(\d+)\s*(?:يوم|ايام)/);
  if (agoM) return shiftDateSafe_(todayStr, -Number(agoM[1]));
  if (/الاسبوع اللي فات|الاسبوع اللى فات/.test(text)) return shiftDateSafe_(todayStr, -7);

  // "يوم 5" -> 5th of current month (or previous month if day > today's day)
  const dayM = text.match(/يوم\s*(\d{1,2})/);
  if (dayM) {
    const d = Number(dayM[1]);
    if (d >= 1 && d <= 31) {
      const parts = todayStr.split('-').map(Number);
      let y = parts[0];
      let m = parts[1];
      if (d > parts[2]) {
        m -= 1;
        if (m === 0) { m = 12; y -= 1; }
      }
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  return todayStr;
}

function extractPersonFromArabic_(text) {
  for (let i = 0; i < PERSON_ALIASES.length; i++) {
    const entry = PERSON_ALIASES[i];
    for (let j = 0; j < entry.aliases.length; j++) {
      const al = normalizeArabicDigitsAndText_(entry.aliases[j]);
      if (text.indexOf(al) >= 0) {
        return entry.canonical;
      }
    }
  }
  return '';
}

function detectIntentAndDirection_(text, person, parentIntent) {
  // 1) Currency exchange
  if (/(غيرت|بدلت|فكيت|تغيير|تبديل)/.test(text) && /(دولار|ريال|يورو|عملة)/.test(text)) {
    return { type: 'تغيير عملة', personDirection: '', linkToPersonDebt: false, isDefault: false };
  }

  // 2) Gold purchase / sale
  if (/(سبيكة|سبايك|ذهب|دهب|جرام دهب|جرام ذهب|عيار 21|عيار 24)/.test(text)) {
    return { type: 'ذهب واستثمار', personDirection: '', linkToPersonDebt: false, isDefault: false };
  }

  // 3) Person paid FOR me -> Expense + Linked Debt
  if (person && /(دفع عني|دفع عنى|دفعلي|دفعلى|دفع بدالي|دفع بدالى|دفعلي|حاسب عني)/.test(text)) {
    return {
      type: 'مصروف',
      personDirection: PERSON_DIRECTIONS.I_OWE,
      linkToPersonDebt: true,
      isDefault: false
    };
  }

  // 4) I paid FOR / gave TO person -> Person ledger (لي عليه)
  if (person && /(دفعت عن|دفعت ل|اديت|أديت|سددت|سلفت|حولت ل|بعت ل|اعطيت)/.test(text)) {
    return {
      type: 'أشخاص',
      personDirection: PERSON_DIRECTIONS.OWED_TO_ME,
      linkToPersonDebt: false,
      isDefault: false
    };
  }

  // 5) Direct Person transfer (أخدت ... من فلان / استلفت ... من فلان / فلان اداني)
  if (
    person &&
    (/(?:اخدت|خدت|استلفت|استلمت|جالي|جالى).*(?:^|\s)من(?=\s|$)/.test(text) ||
      /(اداني|ادانى|بعتلي|بعتلى|حولي|حولى|فيزا الحاج)/.test(text))
  ) {
    return {
      type: 'أشخاص',
      personDirection: PERSON_DIRECTIONS.I_OWE,
      linkToPersonDebt: false,
      isDefault: false
    };
  }
  if (person && /(رجعلي|رجعلى|سددلي|سددلى)/.test(text)) {
    return {
      type: 'أشخاص',
      personDirection: PERSON_DIRECTIONS.I_OWE,
      linkToPersonDebt: false,
      isDefault: false
    };
  }

  // 6) Income
  if (/(جالي|جالى|قبضت|استلمت|نزل لي|نزللى|راتب|مكافاة|مكافاه|فريلانس|ربح|عائد|دخل)/.test(text)) {
    return { type: 'إيراد', personDirection: '', linkToPersonDebt: false, isDefault: false };
  }

  // 7) Explicit expense verb
  if (/(صرفت|دفعت|اشتريت|جبت|شحنت|اتبرعت|تبرعت|حولت)/.test(text)) {
    return { type: 'مصروف', personDirection: '', linkToPersonDebt: false, isDefault: false };
  }

  if (parentIntent && !parentIntent.isDefault) {
    return Object.assign({}, parentIntent);
  }
  return { type: 'مصروف', personDirection: '', linkToPersonDebt: false, isDefault: true };
}

function maskDateLiteralsEqualLen_(seg) {
  return String(seg || '')
    .replace(/\d{4}-\d{2}-\d{2}/g, (m) => ' '.repeat(m.length))
    .replace(/\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/g, (m) => ' '.repeat(m.length))
    .replace(/يوم\s*\d{1,2}/g, (m) => ' '.repeat(m.length))
    .replace(/من\s*\d+\s*(?:يوم|ايام)/g, (m) => ' '.repeat(m.length));
}

function hasStandaloneAmountHint_(seg) {
  const cleaned = maskDateLiteralsEqualLen_(convertArabicWordsToNumbers_(seg));
  return /(?:^|[\s\u0628])\d+(?:\.\d+)?(?=\s|$|[^\d\/-])/.test(cleaned);
}

function splitSegmentByWaw_(segment) {
  const out = [];
  let lastCut = 0;
  const re = /\s+و/g;
  let m;

  while ((m = re.exec(segment)) !== null) {
    const leftSeg = segment.slice(lastCut, m.index).trim();
    const afterW = m.index + m[0].length;
    const rightRest = segment.slice(afterW).trim();
    if (!leftSeg || !rightRest) continue;

    const nextWIdx = rightRest.search(/\s+و/);
    const rightImmediate = (nextWIdx >= 0 ? rightRest.slice(0, nextWIdx) : rightRest).trim();

    const verbStartRe = /^(?:صرفت|دفعت|اشتريت|جبت|شحنت|اخدت|خدت|اديت|أديت|سددت|سلفت|حولت|جالي|جالى|قبضت|استلمت|اتبرعت|تبرعت)(?=\s|$)/;
    const isExplicitVerbRight = verbStartRe.test(rightImmediate);

    // Protect currency exchange or gold purchase phrases unless right side clearly begins a separate transaction verb
    if (/(?:غيرت|بدلت|فكيت|سبيكة|دهب|ذهب)/.test(leftSeg) && !isExplicitVerbRight) {
      continue;
    }

    const leftHasAmt = hasStandaloneAmountHint_(leftSeg);
    const rightHasAmt = hasStandaloneAmountHint_(rightImmediate);

    if ((leftHasAmt && rightHasAmt) || (leftHasAmt && isExplicitVerbRight)) {
      out.push(leftSeg);
      lastCut = afterW;
    }
  }

  const tail = segment.slice(lastCut).trim();
  if (tail) out.push(tail);
  return out.length > 0 ? out : [segment];
}

function stripDateWordsAndPrefixes_(txt) {
  return maskDateLiteralsEqualLen_(txt)
    .replace(/(?:^|\s)(?:انا|النهاردة|النهارده|اليوم|اول امبارح|امبارح|امس|من يومين|الاسبوع اللي فات|الاسبوع اللى فات|صرفت|دفعت|اشتريت|جبت|شحنت|اخدت|خدت|اديت|أديت|سددت|سلفت|حولت|جالي|جالى|قبضت|استلمت|اتبرعت|تبرعت|في|فى|من|على|عشان|عشن)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findAmountTokensForSplit_(segment) {
  const masked = maskDateLiteralsEqualLen_(segment);
  const re = /(?:^|\s)((?:بحوالي|بمبلغ|بسعر|سعر|تمن|بـ|ب(?=\s*\d))?)\s*(\d+(?:\.\d+)?)\s*(جنيه|جنيها|ج\.م|egp|دولار|usd|\$|ريال|ر\.س|sar|يورو|eur|€|كيلو|كجم|جم|جرام|غرام|لتر|مل|سم|متر|بوصة|علبة|كيس|باكو|زجاجة|ازازة|قطع|قطعة|مرة|مرات|شهور|شهر|ايام|يوم|سنين|سنة)?(?=\s|$|[،.])/gi;
  const unitOnlyRe = /^(?:كيلو|كجم|جم|جرام|غرام|لتر|مل|سم|متر|بوصة|علبة|كيس|باكو|زجاجة|ازازة|قطع|قطعة|مرة|مرات|شهور|شهر|ايام|يوم|سنين|سنة)$/i;

  const rawTokens = [];
  let m;
  while ((m = re.exec(masked)) !== null) {
    const fullStr = m[0];
    const leadWsMatch = fullStr.match(/^\s*/);
    const leadWsLen = leadWsMatch ? leadWsMatch[0].length : 0;
    const tokenStart = m.index + leadWsLen;
    const tokenEnd = re.lastIndex;
    const prefixTok = (m[1] || '').trim();
    const unitTok = (m[3] || '').trim();

    if (unitTok && unitOnlyRe.test(unitTok)) continue;

    rawTokens.push({
      start: tokenStart,
      end: tokenEnd,
      hasPriceHint: Boolean(prefixTok || unitTok),
      hasCurrency: Boolean(unitTok)
    });
  }

  // Drop bare count numbers immediately before "<noun> <explicitPrice>" (e.g. "اشتريت 2 زبادي ب14 جنيه")
  const filtered = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const curTok = rawTokens[i];
    const prevEnd = filtered.length > 0 ? filtered[filtered.length - 1].end : 0;
    const betweenPrev = stripDateWordsAndPrefixes_(segment.slice(prevEnd, curTok.start));
    const nextTok = i + 1 < rawTokens.length ? rawTokens[i + 1] : null;
    if (!curTok.hasPriceHint && !betweenPrev && nextTok && nextTok.hasPriceHint) {
      continue;
    }
    filtered.push(curTok);
  }
  return filtered;
}

function splitSegmentByAdjacentAmounts_(segment) {
  if (/(?:غيرت|بدلت|فكيت|سبيكة|دهب|ذهب)/.test(segment)) {
    return [segment];
  }
  const tokens = findAmountTokensForSplit_(segment);
  if (tokens.length < 2) {
    return [segment];
  }

  const prefixBeforeFirst = stripDateWordsAndPrefixes_(segment.slice(0, tokens[0].start));
  const slices = [];

  if (prefixBeforeFirst.length > 0) {
    // Pattern A: "<Item1> <Price1> <Item2> <Price2>..."
    let startIdx = 0;
    for (let i = 0; i < tokens.length - 1; i++) {
      const cutAt = tokens[i].end;
      const between = stripDateWordsAndPrefixes_(segment.slice(cutAt, tokens[i + 1].start));
      if (!between) {
        return [segment];
      }
      slices.push(segment.slice(startIdx, cutAt).trim());
      startIdx = cutAt;
    }
    slices.push(segment.slice(startIdx).trim());
  } else {
    // Pattern B: "<Verb>? <Price1> <Item1> <Price2> <Item2>..."
    const tailText = stripDateWordsAndPrefixes_(segment.slice(tokens[tokens.length - 1].end));
    if (!tailText) {
      return [segment];
    }
    let startIdx = 0;
    for (let i = 1; i < tokens.length; i++) {
      const between = stripDateWordsAndPrefixes_(segment.slice(tokens[i - 1].end, tokens[i].start));
      if (!between) {
        return [segment];
      }
      slices.push(segment.slice(startIdx, tokens[i].start).trim());
      startIdx = tokens[i].start;
    }
    slices.push(segment.slice(startIdx).trim());
  }

  const valid = slices.filter((s) => s.length > 0 && stripDateWordsAndPrefixes_(s.replace(/\d+(?:\.\d+)?/g, ' ')).length > 0);
  return valid.length === slices.length && valid.length >= 2 ? valid : [segment];
}

function splitMultiTransactionClauses_(text) {
  const preConverted = convertArabicWordsToNumbers_(text);
  // First split on explicit commas ("،") only when both sides carry amounts
  const commaParts = preConverted.split(/\s*،\s*/).map((s) => s.trim()).filter(Boolean);
  const commaMerged = [];
  for (let i = 0; i < commaParts.length; i++) {
    const cur = commaParts[i];
    if (commaMerged.length === 0) {
      commaMerged.push(cur);
    } else {
      const prev = commaMerged[commaMerged.length - 1];
      if (hasStandaloneAmountHint_(prev) && hasStandaloneAmountHint_(cur)) {
        commaMerged.push(cur);
      } else {
        commaMerged[commaMerged.length - 1] = `${prev} ${cur}`.trim();
      }
    }
  }

  const wawOut = [];
  for (let i = 0; i < commaMerged.length; i++) {
    const subParts = splitSegmentByWaw_(commaMerged[i]);
    for (let j = 0; j < subParts.length; j++) {
      const cleanSeg = subParts[j].trim();
      if (cleanSeg) wawOut.push(cleanSeg);
    }
  }

  // Finally split unpunctuated/space-separated multi-item phrases (e.g. "اشتريت زبادي ب7 جنيه ملح ب3 جنيه")
  const finalOut = [];
  for (let i = 0; i < wawOut.length; i++) {
    const adjParts = splitSegmentByAdjacentAmounts_(wawOut[i]);
    for (let j = 0; j < adjParts.length; j++) {
      if (adjParts[j]) finalOut.push(adjParts[j]);
    }
  }
  return finalOut.length > 0 ? finalOut : [text];
}

function extractAmountAndCurrency_(text, txType) {
  let working = convertArabicWordsToNumbers_(text);

  // Check Gold grams first (e.g. "5 جرام دهب" + optional "بـ 32500 جنيه")
  if (txType === 'ذهب واستثمار') {
    const karat21 = /عيار\s*21/.test(working);
    const goldCur = karat21 ? 'GOLD_21K' : 'GOLD_24K';
    const gramM = working.match(/(\d+(?:\.\d+)?)\s*(?:جرام|غرام|جم|g)(?=\s|$)/i);
    const priceM = working.match(/(?:^|\s)(?:ب|سعر|تمنها|ثمنها|بمبلغ)\s*(\d+(?:\.\d+)?)\s*(?:جنيه|ج|egp)?(?=\s|$)/i);
    const grams = gramM ? Number(gramM[1]) : 1;
    const egpPaid = priceM ? Number(priceM[1]) : null;
    return {
      amount: grams,
      currency: goldCur,
      currencyExplicit: true,
      counterCurrency: egpPaid ? 'EGP' : '',
      counterAmount: egpPaid
    };
  }

  // Check Currency Exchange ("غيرت 500 ريال بـ 7200 جنيه")
  if (txType === 'تغيير عملة') {
    const exM = working.match(
      /(\d+(?:\.\d+)?)\s*(دولار|ريال|يورو|usd|sar|eur)\s*(?:مقابل|بقيمة|بـ|لـ|ب|ل)?\s*(\d+(?:\.\d+)?)?\s*(?:جنيه|ج|egp)?/i
    );
    if (exM) {
      const fCur = mapCurrencyToken_(exM[2]);
      return {
        amount: Number(exM[1]),
        currency: fCur,
        currencyExplicit: true,
        counterCurrency: exM[3] ? 'EGP' : '',
        counterAmount: exM[3] ? Number(exM[3]) : null
      };
    }
  }

  // Standard: find number + optional currency token (preferring currency token > "ب" price prefix > bare number)
  const numCurRegex = /(?:^|\s)((?:بحوالي|بمبلغ|بسعر|سعر|تمن|بـ|ب(?=\s*\d))?)\s*(\d+(?:\.\d+)?)\s*(جنيه|جنيها|ج\.م|egp|دولار|usd|\$|ريال|ر\.س|sar|يورو|eur|€)?/gi;
  let bestPrefixed = null;
  let best = { amount: 0, currency: 'EGP', currencyExplicit: false };
  let match;
  while ((match = numCurRegex.exec(working)) !== null) {
    const val = Number(match[2]);
    if (!val || isNaN(val)) continue;
    // Skip year-like numbers inside ISO dates
    const idx = match.index;
    const around = working.slice(Math.max(0, idx - 2), idx + match[0].length + 2);
    if (/\d{4}-\d{2}/.test(around) || /\/\d/.test(around)) continue;

    const curTok = match[3] ? mapCurrencyToken_(match[3]) : null;
    if (curTok) {
      return { amount: val, currency: curTok, currencyExplicit: true };
    }
    const prefixTok = (match[1] || '').trim();
    if (prefixTok && !bestPrefixed) {
      bestPrefixed = { amount: val, currency: 'EGP', currencyExplicit: false };
    }
    if (best.amount === 0) {
      best = { amount: val, currency: 'EGP', currencyExplicit: false };
    }
  }
  if (bestPrefixed) {
    best = bestPrefixed;
  }

  // Check if currency word appeared later without adjacency (e.g. "بعت 500 شغل بالدولار")
  if (!best.currencyExplicit) {
    const lateCur = detectAnyCurrencyMention_(working);
    if (lateCur) {
      best.currency = lateCur;
      best.currencyExplicit = true;
    }
  }
  return best;
}

function mapCurrencyToken_(tok) {
  const t = String(tok || '').toLowerCase().trim();
  if (/^(دولار|usd|\$)$/.test(t)) return 'USD';
  if (/^(ريال|ر\.س|sar)$/.test(t)) return 'SAR';
  if (/^(يورو|eur|€)$/.test(t)) return 'EUR';
  if (/^(جنيه|جنيها|ج\.م|egp)$/.test(t)) return 'EGP';
  return null;
}

function detectAnyCurrencyMention_(text) {
  if (/(دولار|usd|\$)/i.test(text)) return 'USD';
  if (/(ريال|sar)/i.test(text)) return 'SAR';
  if (/(يورو|eur|€)/i.test(text)) return 'EUR';
  if (/(جنيه|egp)/i.test(text)) return 'EGP';
  return null;
}

/**
 * تحويل الأرقام المصرية المنطوقة بالحروف إلى أرقام حسابية
 * أمثلة: "خمسمية جنيه" -> "500 جنيه", "ألفين ونص" -> "2500", "تلت تلاف" -> "3000"
 */
function convertArabicWordsToNumbers_(text) {
  let out = ' ' + text + ' ';

  // Specific compound multipliers first, then general thousands
  const exactMap = [
    [/عشر تلاف|عشرة الاف/g, ' 10000 '],
    [/تسع تلاف|تسعة الاف/g, ' 9000 '],
    [/تمن تلاف|ثمانية الاف/g, ' 8000 '],
    [/سبع تلاف|سبعة الاف/g, ' 7000 '],
    [/ست تلاف|ستة الاف/g, ' 6000 '],
    [/خمس تلاف|خمسة الاف/g, ' 5000 '],
    [/اربع تلاف|اربعة الاف/g, ' 4000 '],
    [/تلت تلاف|تلات تلاف|ثلاثة الاف/g, ' 3000 '],
    [/الفين ونص/g, ' 2500 '],
    [/الفين/g, ' 2000 '],
    [/الف ونص/g, ' 1500 '],
    [/الف وربع/g, ' 1250 '],
    [/(\d+)\s*(?:الاف|تلاف)/g, (_, n) => ` ${Number(n) * 1000} `],
    [/(^|\s)الف(?=\s|$)/g, '$11000 '],
    [/تسعمية|تسعمائة|تسعميه/g, ' 900 '],
    [/تمنمية|ثمانمائة|تمنميه/g, ' 800 '],
    [/سبعمية|سبعمائة|سبعميه/g, ' 700 '],
    [/ستمية|ستمائة|ستميه/g, ' 600 '],
    [/خمسمية|خمسمائة|خمسميه/g, ' 500 '],
    [/ربعمية|ربعمائة|ربعميه/g, ' 400 '],
    [/تلتمية|تلاتمية|ثلاثمائة|تلتميه/g, ' 300 '],
    [/ميتين|مئتين|متين/g, ' 200 '],
    [/مية ونص|ميه ونص/g, ' 150 '],
    [/(^|\s)(ب)?(?:مية|ميه|مائة)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}100 `],
    [/(^|\s)(ب)?تسعين(?=\s|$)/g, (_, s, b) => `${s}${b || ''}90 `],
    [/(^|\s)(ب)?(?:تمانين|ثمانين)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}80 `],
    [/(^|\s)(ب)?سبعين(?=\s|$)/g, (_, s, b) => `${s}${b || ''}70 `],
    [/(^|\s)(ب)?ستين(?=\s|$)/g, (_, s, b) => `${s}${b || ''}60 `],
    [/(^|\s)(ب)?خمسين(?=\s|$)/g, (_, s, b) => `${s}${b || ''}50 `],
    [/(^|\s)(ب)?اربعين(?=\s|$)/g, (_, s, b) => `${s}${b || ''}40 `],
    [/(^|\s)(ب)?(?:تلاتين|ثلاثين)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}30 `],
    [/(^|\s)(ب)?عشرين(?=\s|$)/g, (_, s, b) => `${s}${b || ''}20 `],
    [/(^|\s)(ب)?(?:خمسطاشر|خمسة عشر)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}15 `],
    [/(^|\s)(ب)?(?:عشرة|عشره)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}10 `],
    [/(^|\s)(ب)?(?:تسعة|تسعه)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}9 `],
    [/(^|\s)(ب)?(?:تمانية|ثمانية|تمانيه|ثمانيه)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}8 `],
    [/(^|\s)(ب)?(?:سبعة|سبعه)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}7 `],
    [/(^|\s)(ب)?(?:ستة|سته)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}6 `],
    [/(^|\s)(ب)?(?:خمسة|خمسه)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}5 `],
    [/(^|\s)(ب)?(?:اربعة|اربعه)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}4 `],
    [/(^|\s)(ب)?(?:تلاتة|ثلاثة|تلاته|ثلاثه)(?=\s|$)/g, (_, s, b) => `${s}${b || ''}3 `]
  ];

  for (let i = 0; i < exactMap.length; i++) {
    out = out.replace(exactMap[i][0], exactMap[i][1]);
  }

  // Handle valid compound numbers like "200 و 50" or "1000 و 500", without merging separate item prices like "7 و 3"
  out = out.replace(/(\d+)\s+و\s+(\d+)/g, (full, aStr, bStr) => {
    const a = Number(aStr);
    const b = Number(bStr);
    if ((a >= 1000 && b < 1000) || (a >= 100 && a % 100 === 0 && b < 100) || (a >= 20 && a % 10 === 0 && b < 10)) {
      return String(a + b);
    }
    return full;
  });
  // Handle "500 ونص" / "10 ونص"
  out = out.replace(/(\d+)\s+ونص(?=\s|$)/g, (_, a) => {
    const n = Number(a);
    return String(n >= 100 ? n + 50 : n + 0.5);
  });

  return out.replace(/\s+/g, ' ').trim();
}

function extractCleanItemTitle_(clause, person, txType) {
  let s = convertArabicWordsToNumbers_(clause);
  // Strip filler verbs, dates, numbers+currencies
  s = (' ' + s + ' ')
    .replace(/\s+(?:صرفت|دفعت|اشتريت|جبت|شحنت|اتبرعت|تبرعت|حولت|جالي|جالى|قبضت|استلمت|اخدت|خدت|اديت|أديت|سددت|سلفت|غيرت|بدلت|فكيت)(?=\s)/g, ' ')
    .replace(/\s+(?:النهاردة|النهارده|اليوم|اول امبارح|امبارح|امس|من يومين|الاسبوع اللي فات|الاسبوع اللى فات)(?=\s)/g, ' ')
    .replace(/يوم\s*\d{1,2}/g, ' ')
    .replace(/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/g, ' ')
    .replace(/(?:^|\s)(?:بحوالي|ب|تمن|سعر|مبلغ)?\s*\d+(?:\.\d+)?\s*(?:جنيه|جنيها|ج\.م|egp|دولار|usd|\$|ريال|ر\.س|sar|يورو|eur|€|جرام|غرام|جم)?(?=\s)/gi, ' ')
    .replace(/(?:^|\s)ب\d+(?:\.\d+)?/g, ' ')
    .replace(/\s+(?:في|فى|من|على|عشان|عشن|لـ|ل|بـ|ب|عني|عنى|بدالي|بدالى)(?=\s)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!s && txType === 'أشخاص' && person) {
    return `معاملة مع ${person}`;
  }
  if (s && txType === 'أشخاص' && person && s.indexOf(person) < 0) {
    return `${s} (${person})`;
  }
  return s;
}

function keywordMatchesText_(hay, rawKw) {
  const k = normalizeArabicDigitsAndText_(rawKw || '').toLowerCase();
  if (!k) return false;
  if (k.length >= 4 || k.indexOf(' ') >= 0) {
    return hay.indexOf(k) >= 0;
  }
  const escKw = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)(?:وب|وال|بال|كال|فال|لل|ال|و|ب|ل|ك|ف)?${escKw}(?=\\s|$)`);
  return re.test(hay);
}

function classifyItem_(cleanItem, fullClause, txType, person, learnedRules) {
  const hay = `${cleanItem} ${fullClause}`.toLowerCase();

  // 1) Check dynamic sheet learned rules first (longest keyword match wins)
  let bestRule = null;
  let bestLen = 0;
  for (let i = 0; i < (learnedRules || []).length; i++) {
    const r = learnedRules[i];
    const kw = normalizeArabicDigitsAndText_(r.keyword || '').toLowerCase();
    if (!kw || kw.length < 2) continue;
    if (keywordMatchesText_(hay, kw) && kw.length > bestLen) {
      bestRule = r;
      bestLen = kw.length;
    }
  }
  if (bestRule) {
    return {
      category: bestRule.category || 'أخرى',
      overrideType: bestRule.type || null,
      defaultCurrency: bestRule.currency || null,
      fallbackTitle: bestRule.keyword
    };
  }

  // 2) Check built-in Egyptian Arabic keyword rules
  for (let i = 0; i < BUILTIN_KEYWORD_RULES.length; i++) {
    const rule = BUILTIN_KEYWORD_RULES[i];
    for (let j = 0; j < rule.kw.length; j++) {
      if (keywordMatchesText_(hay, rule.kw[j])) {
        return {
          category: rule.cat,
          overrideType: rule.type || null,
          defaultCurrency: null,
          fallbackTitle: rule.kw[j]
        };
      }
    }
  }

  // 3) If linked to family person without explicit category
  if (person && txType === 'مصروف') {
    return { category: 'عائلة وأشخاص', overrideType: null, defaultCurrency: null, fallbackTitle: person };
  }

  return { category: 'أخرى', overrideType: null, defaultCurrency: null, fallbackTitle: cleanItem };
}

function enrichDraftItemsWithRates_(result) {
  const cacheRates = {};
  result.items = (result.items || []).map((it, idx) => {
    const cur = it.currency || 'EGP';
    const dt = it.date || getTodayCairoStrSafe_();
    let rateInfo;
    if (it.customRate && Number(it.customRate) > 0) {
      rateInfo = {
        rate: Number(it.customRate),
        source: 'واقع المعاملة / يدوي',
        dateUsed: dt
      };
    } else {
      const k = `${cur}|${dt}`;
      if (!cacheRates[k]) {
        cacheRates[k] = typeof getRateForDate === 'function'
          ? getRateForDate(cur, dt)
          : { rate: 1, source: 'افتراضي', dateUsed: dt };
      }
      rateInfo = cacheRates[k];
    }

    const amt = Number(it.amount) || 0;
    const rate = Number(rateInfo.rate) || 1;
    const egpVal = Math.round(amt * rate * 100) / 100;

    return Object.assign({}, it, {
      draftId: `DRAFT-${Date.now()}-${idx}`,
      rate: rate,
      egpValue: egpVal,
      rateSource: rateInfo.source,
      rateDateUsed: rateInfo.dateUsed || dt
    });
  });
  return result;
}

function getTodayCairoStrSafe_() {
  if (typeof getTodayCairoStr_ === 'function') return getTodayCairoStr_();
  return new Date().toISOString().slice(0, 10);
}

function shiftDateSafe_(dateStr, deltaDays) {
  if (typeof shiftDateStr_ === 'function') return shiftDateStr_(dateStr, deltaDays);
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}
// === END SHARED CLIENT PARSER ===

// Node.js unit-test export support (harmless in Google Apps Script V8)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    parseVoiceOrTextInput: parseVoiceOrTextInput,
    parseLocallyEgyptianArabic_: parseLocallyEgyptianArabic_,
    convertArabicWordsToNumbers_: convertArabicWordsToNumbers_,
    extractDateFromArabic_: extractDateFromArabic_
  };
}
