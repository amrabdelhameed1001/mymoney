/**
 * Automated unit tests for Config.gs + ParserService.gs
 * Runs in Node.js VM to simulate the Google Apps Script V8 shared global scope.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const learnedRules = JSON.parse(
  fs.readFileSync(
    'C:\\Users\\amrab\\.gemini\\antigravity\\brain\\c1f00569-8205-4ce0-9909-a0456ed04837\\scratch\\learned_rules.json',
    'utf8'
  )
);

// Mock Apps Script globals so Config.gs and ParserService.gs load cleanly
const sandbox = {
  console,
  Date,
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  RegExp,
  JSON,
  getRateForDate: (cur, dt) => {
    const map = { EGP: 1, USD: 54.02, SAR: 14.4, EUR: 57.1, GOLD_24K: 6477.24, GOLD_21K: 5667.59 };
    return { ok: true, currency: cur, dateRequested: dt, dateUsed: dt, rate: map[cur] || 1, source: 'MockInternetRate' };
  },
  PropertiesService: {
    getScriptProperties: () => ({ getProperty: () => '' })
  },
  loadLearnedRulesSafe_: () => learnedRules
};
vm.createContext(sandbox);

const configCode = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Config.gs'), 'utf8');
const parserCode = fs.readFileSync(path.join(__dirname, '..', 'gas', 'ParserService.gs'), 'utf8');
vm.runInContext(configCode, sandbox);
vm.runInContext(parserCode, sandbox);

const TODAY = '2026-12-14';
const YESTERDAY = '2026-12-13';
const TWO_DAYS_AGO = '2026-12-12';

function parse(text) {
  return sandbox.parseVoiceOrTextInput(text, { todayStr: TODAY, learnedRules });
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`✅ ${name}`);
  } catch (err) {
    console.error(`❌ ${name}:`, err.message);
    process.exitCode = 1;
  }
}

test('1. Basic fruit expense with explicit "النهاردة"', () => {
  const r = parse('صرفت 500 جنيه فواكه النهاردة');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.items.length, 1);
  assert.strictEqual(r.items[0].type, 'مصروف');
  assert.strictEqual(r.items[0].amount, 500);
  assert.strictEqual(r.items[0].currency, 'EGP');
  assert.strictEqual(r.items[0].category, 'فاكهة');
  assert.strictEqual(r.items[0].date, TODAY);
});

test('2. Omitted date defaults to TODAY', () => {
  const r = parse('شحنت رصيد 100 جنيه');
  assert.strictEqual(r.items[0].date, TODAY);
  assert.strictEqual(r.items[0].category, 'نت وفون');
  assert.strictEqual(r.items[0].amount, 100);
});

test('3. "إمبارح" resolves to yesterday', () => {
  const r = parse('جبت فطار بـ 65 جنيه إمبارح');
  assert.strictEqual(r.items[0].date, YESTERDAY);
  assert.strictEqual(r.items[0].amount, 65);
  assert.strictEqual(r.items[0].category, 'أكل وشرب');
});

test('4. "أول إمبارح" resolves to 2 days ago', () => {
  const r = parse('دفعت جلسة تقويم 1000 جنيه أول إمبارح');
  assert.strictEqual(r.items[0].date, TWO_DAYS_AGO);
  assert.strictEqual(r.items[0].category, 'علاج وتقويم');
  assert.strictEqual(r.items[0].amount, 1000);
});

test('5. Arabic spoken words + Arabic-Indic digits', () => {
  const r1 = parse('صرفت خمسمية جنيه مواصلات الكلية');
  assert.strictEqual(r1.items[0].amount, 500);
  assert.strictEqual(r1.items[0].category, 'مرواح الكلية');

  const r2 = parse('دفعت ألفين ونص كورس انجلش');
  assert.strictEqual(r2.items[0].amount, 2500);
  assert.strictEqual(r2.items[0].category, 'تعليم وكورسات');

  const r3 = parse('تبرع ٥٠٠ جنيه لأوتاد');
  assert.strictEqual(r3.items[0].amount, 500);
  assert.strictEqual(r3.items[0].category, 'تبرعات');
});

test('6. Income in SAR ("جالي راتب مؤشرات 5000 ريال")', () => {
  const r = parse('جالي راتب مؤشرات 5000 ريال النهاردة');
  assert.strictEqual(r.items[0].type, 'إيراد');
  assert.strictEqual(r.items[0].amount, 5000);
  assert.strictEqual(r.items[0].currency, 'SAR');
  assert.strictEqual(r.items[0].category, 'راتب وشغل');
  assert.strictEqual(r.items[0].rate, 14.4);
  assert.strictEqual(r.items[0].egpValue, 72000);
});

test('7. Income in USD ("استلمت 350 دولار شغل فريلانس إمبارح")', () => {
  const r = parse('استلمت 350 دولار شغل فريلانس إمبارح');
  assert.strictEqual(r.items[0].type, 'إيراد');
  assert.strictEqual(r.items[0].currency, 'USD');
  assert.strictEqual(r.items[0].amount, 350);
  assert.strictEqual(r.items[0].date, YESTERDAY);
  assert.strictEqual(r.items[0].egpValue, 18907);
});

test('8. People: "أخدت من الحاج 2000 جنيه إمبارح"', () => {
  const r = parse('أخدت من الحاج 2000 جنيه إمبارح');
  assert.strictEqual(r.items[0].type, 'أشخاص');
  assert.strictEqual(r.items[0].person, 'الحاج');
  assert.strictEqual(r.items[0].personDirection, sandbox.PERSON_DIRECTIONS.I_OWE);
  assert.strictEqual(r.items[0].amount, 2000);
  assert.strictEqual(r.items[0].date, YESTERDAY);
});

test('9. People: "اديت أحمد 500 دولار سلفة"', () => {
  const r = parse('اديت أحمد 500 دولار سلفة');
  assert.strictEqual(r.items[0].type, 'أشخاص');
  assert.strictEqual(r.items[0].person, 'أحمد');
  assert.strictEqual(r.items[0].personDirection, sandbox.PERSON_DIRECTIONS.OWED_TO_ME);
  assert.strictEqual(r.items[0].currency, 'USD');
  assert.strictEqual(r.items[0].amount, 500);
});

test('10. Person paid FOR me: "الحاج دفع عني 1000 جنيه كورس انجلش"', () => {
  const r = parse('الحاج دفع عني 1000 جنيه كورس انجلش');
  assert.strictEqual(r.items[0].type, 'مصروف');
  assert.strictEqual(r.items[0].category, 'تعليم وكورسات');
  assert.strictEqual(r.items[0].linkToPersonDebt, true);
  assert.strictEqual(r.items[0].person, 'الحاج');
  assert.strictEqual(r.items[0].personDirection, sandbox.PERSON_DIRECTIONS.I_OWE);
});

test('11. Currency exchange: "غيرت 500 ريال بـ 7200 جنيه"', () => {
  const r = parse('غيرت 500 ريال بـ 7200 جنيه');
  assert.strictEqual(r.items[0].type, 'تغيير عملة');
  assert.strictEqual(r.items[0].amount, 500);
  assert.strictEqual(r.items[0].currency, 'SAR');
  assert.strictEqual(r.items[0].counterAmount, 7200);
  assert.strictEqual(r.items[0].rate, 14.4);
  assert.strictEqual(r.items[0].egpValue, 7200);
});

test('12. Gold purchase with custom EGP price & without price', () => {
  const r1 = parse('اشتريت سبيكة دهب 5 جرام ب 32500 جنيه');
  assert.strictEqual(r1.items[0].type, 'ذهب واستثمار');
  assert.strictEqual(r1.items[0].currency, 'GOLD_24K');
  assert.strictEqual(r1.items[0].amount, 5);
  assert.strictEqual(r1.items[0].rate, 6500);
  assert.strictEqual(r1.items[0].egpValue, 32500);

  const r2 = parse('اشتريت 3 جرام ذهب عيار 21');
  assert.strictEqual(r2.items[0].type, 'ذهب واستثمار');
  assert.strictEqual(r2.items[0].currency, 'GOLD_21K');
  assert.strictEqual(r2.items[0].amount, 3);
  assert.strictEqual(r2.items[0].rate, 5667.59);
});

test('13. Multi-item splitting inheriting date ("إمبارح")', () => {
  const r = parse('صرفت 500 فواكه و 150 مواصلات الكلية و 200 شحن نت إمبارح');
  assert.strictEqual(r.items.length, 3);
  assert.strictEqual(r.items[0].amount, 500);
  assert.strictEqual(r.items[0].category, 'فاكهة');
  assert.strictEqual(r.items[0].date, YESTERDAY);
  assert.strictEqual(r.items[1].amount, 150);
  assert.strictEqual(r.items[1].category, 'مرواح الكلية');
  assert.strictEqual(r.items[1].date, YESTERDAY);
  assert.strictEqual(r.items[2].amount, 200);
  assert.strictEqual(r.items[2].category, 'نت وفون');
  assert.strictEqual(r.items[2].date, YESTERDAY);
});

test('14. Relative day "يوم 5" and "من 3 أيام"', () => {
  const r1 = parse('دفعت 300 وورك سبيس يوم 5');
  assert.strictEqual(r1.items[0].date, '2026-12-05');
  assert.strictEqual(r1.items[0].category, 'وورك سبيس');

  const r2 = parse('اشتريت كوتشي جديد بـ 800 جنيه من 3 أيام');
  assert.strictEqual(r2.items[0].date, '2026-12-11');
  assert.strictEqual(r2.items[0].category, 'لبس');
});

test('15. Attached "ب500" and debt repayment "أحمد رجعلي 500 جنيه"', () => {
  const r1 = parse('جبت موز ب500 جنيه');
  assert.strictEqual(r1.items[0].amount, 500);
  assert.strictEqual(r1.items[0].category, 'فاكهة');
  assert.strictEqual(r1.items[0].item, 'موز');

  const r2 = parse('أحمد رجعلي 500 جنيه');
  assert.strictEqual(r2.items[0].type, 'أشخاص');
  assert.strictEqual(r2.items[0].person, 'أحمد');
  assert.strictEqual(r2.items[0].personDirection, sandbox.PERSON_DIRECTIONS.I_OWE);
});

test('16. Split item + attached price ("اشتريت زبادي ب7 جنيه وملح ب3 جنيه")', () => {
  const r = parse('اشتريت زبادي ب7 جنيه وملح ب3 جنيه');
  assert.strictEqual(r.items.length, 2);
  assert.strictEqual(r.items[0].type, 'مصروف');
  assert.strictEqual(r.items[0].item, 'زبادي');
  assert.strictEqual(r.items[0].category, 'أكل وشرب');
  assert.strictEqual(r.items[0].amount, 7);
  assert.strictEqual(r.items[1].type, 'مصروف');
  assert.strictEqual(r.items[1].item, 'ملح');
  assert.strictEqual(r.items[1].category, 'أكل وشرب');
  assert.strictEqual(r.items[1].amount, 3);
});

test('17. Keep single combined item intact ("جبت لب وسوداني ب50 جنيه") & split 3 mixed items', () => {
  const r1 = parse('جبت لب وسوداني ب50 جنيه');
  assert.strictEqual(r1.items.length, 1);
  assert.strictEqual(r1.items[0].amount, 50);
  assert.strictEqual(r1.items[0].category, 'حلويات وتسالي');

  const r2 = parse('اشتريت بيض ولبن ب100 جنيه وزبادي ب7 جنيه وملح ب3 جنيه');
  assert.strictEqual(r2.items.length, 3);
  assert.strictEqual(r2.items[0].amount, 100);
  assert.strictEqual(r2.items[1].amount, 7);
  assert.strictEqual(r2.items[2].amount, 3);
});

test('18. Comma-separated items, spoken single digits ("بسبعة / بتلاتة"), and safe short-word matching', () => {
  const r1 = parse('جبت زبادي بسبعة جنيه، ملح بتلاتة جنيه');
  assert.strictEqual(r1.items.length, 2);
  assert.strictEqual(r1.items[0].amount, 7);
  assert.strictEqual(r1.items[0].category, 'أكل وشرب');
  assert.strictEqual(r1.items[1].amount, 3);
  assert.strictEqual(r1.items[1].category, 'أكل وشرب');

  // "أوراق حكومي" should NOT match "وي" (نت وفون), and "طلب" should NOT match "لب"
  const r2 = parse('دفعت 200 ورق حكومي');
  assert.strictEqual(r2.items[0].category, 'أوراق وخدمات');
});

test('19. Unpunctuated multi-item without "و" (Pattern A: "اشتريت زبادي ب7 جنيه ملح ب3 جنيه")', () => {
  const r = parse('اشتريت زبادي ب7 جنيه ملح ب3 جنيه');
  assert.strictEqual(r.items.length, 2);
  assert.strictEqual(r.items[0].item, 'زبادي');
  assert.strictEqual(r.items[0].amount, 7);
  assert.strictEqual(r.items[0].category, 'أكل وشرب');
  assert.strictEqual(r.items[1].item, 'ملح');
  assert.strictEqual(r.items[1].amount, 3);
  assert.strictEqual(r.items[1].category, 'أكل وشرب');
});

test('20. Unpunctuated "<Price> <Item>" & item-count phrases ("2 زبادي ب14 ملح ب3" & "تونة 200 جرام ب50")', () => {
  const r1 = parse('صرفت 500 فواكه 150 مواصلات الكلية 200 شحن نت إمبارح');
  assert.strictEqual(r1.items.length, 3);
  assert.strictEqual(r1.items[0].amount, 500);
  assert.strictEqual(r1.items[0].category, 'فاكهة');
  assert.strictEqual(r1.items[0].date, YESTERDAY);
  assert.strictEqual(r1.items[1].amount, 150);
  assert.strictEqual(r1.items[1].category, 'مرواح الكلية');
  assert.strictEqual(r1.items[2].amount, 200);
  assert.strictEqual(r1.items[2].category, 'نت وفون');

  const r2 = parse('اشتريت 2 زبادي ب14 جنيه ملح ب3 جنيه');
  assert.strictEqual(r2.items.length, 2);
  assert.strictEqual(r2.items[0].amount, 14);
  assert.strictEqual(r2.items[1].amount, 3);

  const r3 = parse('اشتريت علبة تونة 200 جرام ب50 جنيه');
  assert.strictEqual(r3.items.length, 1);
  assert.strictEqual(r3.items[0].amount, 50);
  assert.strictEqual(r3.items[0].category, 'أكل وشرب');
});

test('21. Receipt image parser (missing key guard + detailed & summary Gemini Vision modes)', () => {
  const noKey = sandbox.parseReceiptImageWithGemini('AAAABBBBCCCCDDDD1234', 'image/jpeg', 'detailed', TODAY);
  assert.strictEqual(noKey.ok, false);
  assert.ok(noKey.error.includes('Gemini API Key'));

  let capturedModeHint = '';
  const prevGetKey = sandbox.getGeminiApiKey_;
  sandbox.getGeminiApiKey_ = () => 'AIzaMockTestKey';
  sandbox.CacheService = { getScriptCache: () => ({ get: () => '', put: () => {}, remove: () => {} }) };
  sandbox.UrlFetchApp = {
    fetch: (url, opts) => {
      const body = JSON.parse(opts.payload);
      const textPart = body.contents[0].parts[0].text;
      const imgPart = body.contents[0].parts[1].inline_data;
      assert.strictEqual(imgPart.mime_type, 'image/jpeg');
      assert.strictEqual(imgPart.data, 'AAAABBBBCCCCDDDD1234');
      capturedModeHint = textPart;
      const mockOut = textPart.indexOf('بند واحد فقط') >= 0
        ? { transcript: 'فاتورة فتح الله — 150 جنيه', items: [{ type: 'مصروف', item: 'فتح الله ماركت', category: 'أكل وشرب', amount: 150, currency: 'EGP', date: '2026-12-10', notes: 'زبادي وملح وعصير' }] }
        : { transcript: 'فاتورة فتح الله', items: [{ type: 'مصروف', item: 'زبادي', category: 'أكل وشرب', amount: 7, currency: 'EGP', date: '2026-12-10', notes: 'فتح الله' }, { type: 'مصروف', item: 'ملح', category: 'أكل وشرب', amount: 3, currency: 'EGP', date: '2026-12-10', notes: 'فتح الله' }] };
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(mockOut) }] } }] })
      };
    }
  };

  try {
    const detailedRes = sandbox.parseReceiptImageWithGemini('AAAABBBBCCCCDDDD1234', 'image/jpeg; charset=binary', 'detailed', TODAY);
    assert.strictEqual(detailedRes.ok, true);
    assert.strictEqual(detailedRes.items.length, 2);
    assert.strictEqual(detailedRes.items[0].item, 'زبادي');
    assert.strictEqual(detailedRes.items[0].date, '2026-12-10');
    assert.strictEqual(detailedRes.items[1].amount, 3);
    assert.ok(detailedRes.engine.indexOf('Gemini Vision') === 0);

    const summaryRes = sandbox.parseReceiptImageWithGemini('AAAABBBBCCCCDDDD1234', 'image/jpeg', 'summary', TODAY);
    assert.strictEqual(summaryRes.ok, true);
    assert.strictEqual(summaryRes.items.length, 1);
    assert.strictEqual(summaryRes.items[0].amount, 150);
    assert.ok(capturedModeHint.indexOf('بند واحد فقط') >= 0);
  } finally {
    sandbox.getGeminiApiKey_ = prevGetKey;
  }
});

console.log(`\nPassed ${passed} tests.`);
