/**
 * Config.gs
 * الإعدادات الأساسية وقاموس التصنيفات والأشخاص والعملات
 * وقواعد التعلم التاريخية المستخرجة من شيت حساباتي (2023–2026).
 */

var DEFAULT_SPREADSHEET_ID = '1oemawdA7kp6zaHJoRC80U3yN6XioMWAfrqc8qT1rU4U';
var ORIGINAL_SPREADSHEET_ID = '1dWYokjW3QVkTUiPeuS-3W_AQB8fKpgxxzWrfQsPLCpA';

var SHEET_NAMES = {
  DASHBOARD: 'لوحة التحكم',
  TRANSACTIONS: 'المعاملات',
  PEOPLE: 'حسابات الأشخاص',
  PEOPLE_SUMMARY: 'ملخص الأشخاص',
  PEOPLE_DIRECTORY: 'دليل الأشخاص',
  WALLETS: 'الأرصدة والعملات',
  RULES: 'التصنيفات والقواعد',
  RATES: 'سجل الأسعار',
  ARCHIVE_FOREIGN: 'أرشيف الأجنبي'
};

// === BEGIN SHARED CONFIG ===
var UNIFIED_CATEGORIES = [
  'تبرعات',
  'أكل وشرب',
  'فاكهة',
  'حلويات وتسالي',
  'نت وفون',
  'مرواح الكلية',
  'تعليم وكورسات',
  'وورك سبيس',
  'مواصلات ومشاوير',
  'علاج وتقويم',
  'أدوات تكنو',
  'لبس',
  'نظافة وأدوات شخصية',
  'شقة ومرافق',
  'أوراق وخدمات',
  'عمرة وأضحية',
  'مناسبات وخروجات',
  'عائلة وأشخاص',
  'شحن وخدمات',
  'حسابات أشخاص',
  'تغيير عملة',
  'ذهب واستثمار',
  'راتب وشغل',
  'أخرى'
];

var TX_TYPES = ['مصروف', 'إيراد', 'أشخاص', 'تغيير عملة', 'ذهب واستثمار'];

var CURRENCY_META = {
  EGP: { code: 'EGP', label: 'جنيه مصري', symbol: 'ج.م', unit: 'جنيه' },
  USD: { code: 'USD', label: 'دولار أمريكي', symbol: '$', unit: 'دولار' },
  SAR: { code: 'SAR', label: 'ريال سعودي', symbol: 'ر.س', unit: 'ريال' },
  EUR: { code: 'EUR', label: 'يورو', symbol: '€', unit: 'يورو' },
  GOLD_24K: { code: 'GOLD_24K', label: 'ذهب عيار 24 (سبائك)', symbol: 'g24', unit: 'جرام ذهب 24' },
  GOLD_21K: { code: 'GOLD_21K', label: 'ذهب عيار 21', symbol: 'g21', unit: 'جرام ذهب 21' }
};

var PERSON_DIRECTIONS = {
  OWED_TO_ME: 'لي عليه (اديت له / دفعت عنه)',
  I_OWE: 'له عليّ (أخدت منه / دفع عني)'
};

var KNOWN_PEOPLE = [
  'الحاج',
  'الحاجة',
  'أحمد',
  'حبيبة',
  'ندى',
  'محمد السيد',
  'خالي سليمان',
  'خالي رضا',
  'عمتي رضا',
  'عمي هاني',
  'عجمي',
  'علاء',
  'تميم'
];

/**
 * مرادفات الكلمات لتوحيد الأسماء والأشخاص أثناء التحليل الصوتي
 */
var PERSON_ALIASES = [
  { canonical: 'الحاجة', aliases: ['الحاجة', 'الحاجه', 'الحا جة', 'أمي', 'امي', 'ماما', 'والدتي'] },
  { canonical: 'الحاج', aliases: ['الحاج', 'الحج', 'بابا', 'والدي', 'أبويا', 'ابويا', 'فيزا الحاج'] },
  { canonical: 'أحمد', aliases: ['أحمد', 'احمد', 'أخويا أحمد', 'اخويا احمد'] },
  { canonical: 'حبيبة', aliases: ['حبيبة', 'حبيبه', 'أختي', 'اختي'] },
  { canonical: 'ندى', aliases: ['ندى', 'ندي'] },
  { canonical: 'محمد السيد', aliases: ['محمد السيد'] },
  { canonical: 'خالي سليمان', aliases: ['خالي سليمان', 'خالى سليمان', 'سليمان'] },
  { canonical: 'خالي رضا', aliases: ['خالي رضا', 'خالى رضا'] },
  { canonical: 'عمتي رضا', aliases: ['عمتي رضا', 'عمتى رضا'] },
  { canonical: 'عمي هاني', aliases: ['عمي هاني', 'عمى هانى', 'عم هاني', 'عم هانى'] },
  { canonical: 'عجمي', aliases: ['عجمي', 'عجمى', 'حاج عجمي', 'الحاج عجمي'] },
  { canonical: 'علاء', aliases: ['علاء'] },
  { canonical: 'تميم', aliases: ['تميم'] }
];

/**
 * قاعدة بيانات الكلمات المفتاحية المتعلمة من شيت حساباتي (2023–2026) + مرادفات عامية مصرية
 */
var BUILTIN_KEYWORD_RULES = [
  // فاكهة
  { kw: ['فاكهة', 'فواكه', 'فواكة', 'موز', 'تفاح', 'عنب', 'تين', 'بطيخ', 'بطيخة', 'سفندي', 'يوسفي', 'برتقال', 'فراولة', 'مانجا', 'جوافة', 'خوخ', 'كمثرى', 'رمان'], cat: 'فاكهة', type: 'مصروف' },
  // أكل وشرب
  { kw: ['فطار', 'غداء', 'غدا', 'عشاء', 'عشا', 'اكل', 'أكل', 'طعمية', 'فول', 'كشري', 'كشرى', 'شاورما', 'فراخ', 'فرخة', 'لحمة', 'بانيه', 'سمك', 'رز', 'مكرونة', 'عيش', 'بيض', 'بيضات', 'لبن', 'زبادي', 'زبادى', 'رايب', 'قشطة', 'جبنة', 'سمنة', 'زبدة', 'زيت', 'ملح', 'سكر', 'دقيق', 'خل', 'صلصة', 'طحينة', 'توابل', 'بهارات', 'كمون', 'فلفل', 'شربة', 'شوربة', 'عدس', 'تونة', 'بسطرمة', 'لانشون', 'كبدة', 'سجق', 'كفتة', 'برجر', 'عسل', 'مربى', 'حلاوة', 'عجوة', 'طماطم', 'بطاطس', 'بصل', 'توم', 'ثوم', 'خيار', 'جزر', 'ليمون', 'لمون', 'بتنجان', 'باذنجان', 'ملوخية', 'خضار', 'سندوتش', 'ساندوتش', 'سندويتش', 'ترمس', 'سوبر ماركت', 'بقالة', 'ماركت', 'فرن', 'مخبز', 'مطعم', 'كريب', 'بيتزا', 'شاي', 'قهوة', 'نسكافيه', 'عصير', 'شربات', 'كاكاو', 'مية', 'مشروبات'], cat: 'أكل وشرب', type: 'مصروف' },
  // حلويات وتسالي
  { kw: ['حلويات', 'جيلاتي', 'ايس كريم', 'بقلاوة', 'بلح الشام', 'بسبوسة', 'كنافة', 'جاتوه', 'تورتة', 'كوكيز', 'شيكولاتة', 'شكولاتة', 'بسكوت', 'كتاكيتو', 'لب', 'سوداني', 'لب وسوداني', 'تسالي', 'تسالى', 'شيبسي', 'جاجوار', 'بلح'], cat: 'حلويات وتسالي', type: 'مصروف' },
  // تبرعات
  { kw: ['تبرع', 'تبرعات', 'صدقة', 'زكاة', 'الغزاوي', 'للغزاوي', 'غزة', 'لغزة', 'أوتاد', 'اوتاد', 'مرسال', 'درب الاحسان', 'مستشفى الحروق', 'مسجد', 'محفظات'], cat: 'تبرعات', type: 'مصروف' },
  // نت وفون
  { kw: ['شحن رصيد', 'رصيد', 'شحن نت', 'باقة نت', 'باقة', 'دفع نت', 'شحن فون', 'فودافون', 'اورنج', 'اتصالات', 'وي', 'نت هوائي', 'فاتورة الأرضي', 'نت وفون', 'فوري', 'شحن كاش'], cat: 'نت وفون', type: 'مصروف' },
  // مرواح الكلية
  { kw: ['مواصلات الكلية', 'فطار الكلية', 'الكلية', 'عصير في الكلية', 'مية في الكلية', 'شاي في الكلية', 'مرواح الكلية'], cat: 'مرواح الكلية', type: 'مصروف' },
  // تعليم وكورسات
  { kw: ['مصاريف الكلية', 'إثبات قيد', 'اثبات قيد', 'كورس', 'انجلش', 'دورة', 'شهادة', 'كتاب', 'طباعة سلايدز', 'تأجيل الترم'], cat: 'تعليم وكورسات', type: 'مصروف' },
  // وورك سبيس
  { kw: ['وورك سبيس', 'ورك سبيس', 'مساحة عمل', 'workspace'], cat: 'وورك سبيس', type: 'مصروف' },
  // مواصلات ومشاوير
  { kw: ['مواصلات', 'مشوار', 'مشاوير', 'اوبر', 'أوبر', 'اندرايف', 'تاكسي', 'ميكروباص', 'قطر', 'قطار', 'سفر', 'البلد', 'مرواح البلد', 'البيطاش', 'مطار', 'تصريح'], cat: 'مواصلات ومشاوير', type: 'مصروف' },
  // علاج وتقويم
  { kw: ['تقويم', 'جلسة تقويم', 'ضرس', 'حشو', 'خلع', 'اسنان', 'أسنان', 'جير', 'دوا', 'دواء', 'علاج', 'دكتور', 'كشف', 'صيدلية', 'تحليل', 'اشعة', 'جيم', 'صحة'], cat: 'علاج وتقويم', type: 'مصروف' },
  // أدوات تكنو
  { kw: ['سماعة', 'ايربودز', 'ماوس', 'كيبورد', 'شاشة', 'هارد', 'رامات', 'راوتر', 'تليفون', 'فون جديد', 'موبايل', 'شاحن', 'كابل', 'كابلات', 'سكرينة', 'جراب', 'حجارة', 'بطارية', 'لابتوب', 'كاميرات', 'باتيدة'], cat: 'أدوات تكنو', type: 'مصروف' },
  // لبس
  { kw: ['لبس', 'هدوم', 'ملابس', 'بنطلون', 'تيشيرت', 'قميص', 'سويتشيرت', 'جاكيت', 'بدلة', 'كوتشي', 'جزمة', 'شبشب', 'طقم داخلي', 'لبس داخلي', 'شراب', 'نضارة'], cat: 'لبس', type: 'مصروف' },
  // نظافة وأدوات شخصية
  { kw: ['حلاقة', 'حلاق', 'كريم', 'شامبو', 'برفان', 'عطر', 'مقص', 'مناديل', 'صابون', 'معجون', 'فرشة', 'ديودرنت', 'منظفات'], cat: 'نظافة وأدوات شخصية', type: 'مصروف' },
  // شقة ومرافق
  { kw: ['شقة', 'شقتي', 'كهربا', 'كهرباء', 'مية', 'غاز', 'سباكة', 'عداد', 'عدادات', 'فلتر', 'شمعات الفلتر', 'كاتيل', 'ايجار', 'صيانة'], cat: 'شقة ومرافق', type: 'مصروف' },
  // أوراق وخدمات
  { kw: ['جواز سفر', 'جواز السفر', 'باسبور', 'نقابة', 'بطاقة', 'فيش', 'اوراق', 'أوراق', 'حكومي', 'رسوم', 'جومه', 'جومة', 'قلم', 'ادوات مكتبية'], cat: 'أوراق وخدمات', type: 'مصروف' },
  // عمرة وأضحية
  { kw: ['عمرة', 'أضحية', 'اضحية', 'احرام', 'مستلزمات عمرة'], cat: 'عمرة وأضحية', type: 'مصروف' },
  // مناسبات وخروجات
  { kw: ['نقطة', 'عيدية', 'هدية', 'خطوبة', 'فرح', 'خروجة', 'فسحة', 'بحر', 'تخرج', 'عزومة', 'كوي قميص'], cat: 'مناسبات وخروجات', type: 'مصروف' },
  // شحن وخدمات
  { kw: ['شحن دولي'], cat: 'شحن وخدمات', type: 'مصروف' },
  // ذهب واستثمار
  { kw: ['سبيكة', 'سبايك', 'دهب', 'ذهب', 'جنيه دهب', 'عيار 21', 'عيار 24'], cat: 'ذهب واستثمار', type: 'ذهب واستثمار' },
  // تغيير عملة
  { kw: ['تغيير عملة', 'تغيير دولار', 'تبديل ريال', 'فك دولار', 'فك ريال', 'غيرت', 'بدلت', 'فكيت'], cat: 'تغيير عملة', type: 'تغيير عملة' },
  // راتب وشغل (إيرادات)
  { kw: ['راتب', 'مؤشرات', 'قبض', 'مكافأة', 'مكافئة', 'فريلانس', 'شغل مع', 'مستقل', 'عمولة', 'بونص'], cat: 'راتب وشغل', type: 'إيراد' }
];
// === END SHARED CONFIG ===

function getGeminiApiKey_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '';
  } catch (e) {
    return '';
  }
}

function setGeminiApiKey(key) {
  const clean = String(key || '').trim();
  const props = PropertiesService.getScriptProperties();
  if (!clean) {
    props.deleteProperty('GEMINI_API_KEY');
    return { ok: true, hasKey: false };
  }
  props.setProperty('GEMINI_API_KEY', clean);
  return { ok: true, hasKey: true };
}

function getWebApiToken_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('WEB_API_TOKEN') || '';
  } catch (e) {
    return '';
  }
}

function setWebApiToken(token) {
  const clean = String(token || '').trim();
  const props = PropertiesService.getScriptProperties();
  if (!clean) {
    props.deleteProperty('WEB_API_TOKEN');
    return { ok: true, hasToken: false };
  }
  props.setProperty('WEB_API_TOKEN', clean);
  return { ok: true, hasToken: true };
}

function isStealthVaultEnabled_() {
  try {
    const val = PropertiesService.getScriptProperties().getProperty('STEALTH_VAULT_ENABLED');
    return val !== '0';
  } catch (e) {
    return true;
  }
}

function setStealthVaultEnabled(enabled) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('STEALTH_VAULT_ENABLED', enabled ? '1' : '0');
  return { ok: true, stealthEnabled: Boolean(enabled) };
}

function getVaultPasscode_() {
  try {
    return PropertiesService.getScriptProperties().getProperty('VAULT_PASSCODE') || '';
  } catch (e) {
    return '';
  }
}

function setVaultPasscode_(pin) {
  const clean = String(pin || '').trim();
  const props = PropertiesService.getScriptProperties();
  if (!clean) {
    props.deleteProperty('VAULT_PASSCODE');
    return { ok: true, hasVaultPasscode: false };
  }
  props.setProperty('VAULT_PASSCODE', clean);
  return { ok: true, hasVaultPasscode: true };
}

function isVaultAuthorized_(vaultPin) {
  if (!isStealthVaultEnabled_()) return true;
  const saved = getVaultPasscode_();
  return Boolean(saved && String(vaultPin || '').trim() === saved);
}

function isTxSensitiveFxOrGold_(tx) {
  if (!tx) return false;
  const cur = String(tx.currency || 'EGP').toUpperCase().trim();
  const tp = String(tx.type || '').trim();
  const cat = String(tx.category || '').trim();
  return cur !== 'EGP' || tp === 'تغيير عملة' || tp === 'ذهب واستثمار' || cat === 'تغيير عملة' || cat === 'ذهب واستثمار';
}
