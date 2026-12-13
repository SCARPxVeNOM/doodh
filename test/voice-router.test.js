import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parseBazaar } from '../server/voice-router.js';

const now = Date.parse('2026-12-14T04:30:00Z'); // Monday, 10 in the morning in India
const customers = [{ id: 1, name: 'Ramu' }, { id: 2, name: 'Leena' }, { id: 3, name: 'Diya' }];
const openPosts = [{ direction: 'sell' }, { direction: 'buy' }];
const india = (ms) => new Date(ms + 5.5 * 3600_000).toISOString().slice(5, 16);

test('posts: direction, litres, milk, time, rate and fat in Hinglish and Hindi script', () => {
  const sentences = [
    ['Kal subah aath baje tak 15 litre gaay ka doodh chahiye', { direction: 'buy', ml: 15_000, milk: 'cow' }, '12-15T08:00'],
    ['कल सुबह आठ बजे तक 15 लीटर गाय का दूध चाहिए', { direction: 'buy', ml: 15_000, milk: 'cow' }, '12-15T08:00'],
    ['20 लीटर दूध बेचना है आज शाम छह बजे तक 60 रुपये लीटर', { direction: 'sell', ml: 20_000, pricePaise: 6000 }, '12-14T18:00'],
    ['5 kilo gaay ka doodh bacha hai aaj raat 9 baje tak bechna hai', { direction: 'sell', ml: 5000, milk: 'cow' }, '12-14T21:00'],
    ['do sau litre bhains ka doodh bechna hai sadhe chhe fat kal subah tak', { direction: 'sell', ml: 200_000, milk: 'buffalo', fat: 6.5 }, '12-15T10:00'],
    ['shaam ka 10 litre doodh bechna hai kal dopahar 12 baje tak rate pachpan', { ml: 10_000, slot: 'evening', pricePaise: 5500 }, '12-15T12:00'],
    ['sadhe aath baje tak 10 litre doodh bechna hai', { ml: 10_000 }, '12-14T20:30'],
    ['kal 8:30 baje tak 12 litre doodh chahiye', { direction: 'buy', ml: 12_000 }, '12-15T08:30'],
    ['2 ghante mein 20 litre doodh chahiye', { ml: 20_000 }, '12-14T12:00'],
    ['ek hazaar paanch sau litre doodh bechna hai', { ml: 1_500_000 }, null],
    ['aadha litre doodh bechna hai', { ml: 500 }, null],
    ['mujhe 10 litre doodh lena hai', { direction: 'buy', ml: 10_000 }, null],
    ['mere paas 20 litre doodh bacha hai kisi ko chahiye to batao', { direction: 'sell', ml: 20_000 }, null],
    ['भैंस का दूध चाहिए 10 लीटर परसों सुबह 7 बजे तक', { direction: 'buy', milk: 'buffalo', ml: 10_000 }, '12-16T07:00'],
    ['raat 12 baje tak 5 litre doodh bechna hai', { ml: 5000 }, '12-15T00:00'],
    ['20 litre doodh post karo', { direction: null, ml: 20_000 }, null],
  ];
  for (const [text, expected, until] of sentences) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.equal(got?.intent, 'bazaar_post', text);
    for (const [key, value] of Object.entries(expected)) assert.equal(got[key], value, `${text}: ${key}`);
    assert.equal(got.expiresAt && india(got.expiresAt), until, text);
  }
});

test('finding, pickups and managing are told apart', () => {
  const sentences = [
    ['kaun doodh bech raha hai', 'bazaar_find', { direction: 'sell' }], ['doodh dhoondo', 'bazaar_find', { direction: 'sell' }], ['दूध ढूंढो', 'bazaar_find', { direction: 'sell' }],
    ['paas mein doodh kiske paas hai', 'bazaar_find', { direction: 'sell' }], ['bhains ka doodh kahan milega', 'bazaar_find', { milk: 'buffalo' }],
    ['kisko doodh chahiye', 'bazaar_find', { direction: 'buy' }], ['kharidar dikhao', 'bazaar_find', { direction: 'buy' }],
    ['aath litre bik gaya', 'bazaar_pickup', { direction: 'sell', ml: 8000 }], ['आठ लीटर बिक गया', 'bazaar_pickup', { ml: 8000 }], ['8 litre kharid liya', 'bazaar_pickup', { direction: 'buy' }],
    ['das litre diya', 'bazaar_which', { past: 'sell' }], ['aath litre mil gaya', 'bazaar_which', { past: 'buy' }], ['Ramesh ko 8 litre bik gaya', 'bazaar_which', { past: 'sell' }],
    ['doodh bik gaya', 'bazaar_pickup', { direction: 'sell', ml: null, all: false }], ['sara doodh bik gaya', 'bazaar_pickup', { all: true }],
    ['bazaar mein rate kya hai', 'bazaar_find', { direction: 'sell' }], ['bhains wali post band karo', 'bazaar_hold', { kind: 'close', milk: 'buffalo' }],
    ['बाजार से निकलना है', 'bazaar_leave', {}], ['location badlo', 'bazaar_place', {}],
    ['meri post rok do', 'bazaar_hold', { kind: 'pause' }], ['मेरी पोस्ट रोक दो', 'bazaar_hold', { kind: 'pause' }], ['meri post phir se chalu karo', 'bazaar_hold', { kind: 'resume' }],
    ['meri post hata do', 'bazaar_hold', { kind: 'close' }], ['meri post mein rate 55 kar do', 'bazaar_edit', { pricePaise: 5500 }], ['meri post 25 litre kar do', 'bazaar_edit', { ml: 25_000 }],
    ['meri post mein kitna bacha', 'bazaar_balance', {}], ['bazaar mein kitna doodh bacha hai', 'bazaar_balance', {}], ['bazaar wali entry wapas lo', 'bazaar_undo', {}],
    ['bazaar chhodo', 'bazaar_leave', {}], ['बाज़ार छोड़ो', 'bazaar_leave', {}], ['meri jagah badlo', 'bazaar_place', {}], ['block hatao', 'bazaar_unblock', {}], ['dahi kharidna hai', 'bazaar_info', {}],
  ];
  for (const [text, intent, expected] of sentences) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.equal(got?.intent, intent, text);
    for (const [key, value] of Object.entries(expected)) assert.equal(got[key], value, `${text}: ${key}`);
  }
});

test('a named grahak, money without milk, totals and regular needs stay in the khata', () => {
  for (const text of ['Ramu ko 20 litre diya', 'Ramu ko 20 litre bik gaya', 'Leena ko 20 litre doodh chahiye', 'paanch sau mil gaye', '500 rupaye mile', 'Ramesh ko das litre diya',
    'roz 1 litre doodh chahiye', 'kal doodh nahi chahiye', 'pichle mahine kitna doodh becha', 'मोहित को कितना दूध बेचा', 'kal 2 litre extra doodh chahiye', 'naya grahak jodo Gopal 2 litre subah',
    '10 litre doodh kharab ho gaya', 'doodh ka rate kya chal raha hai', 'Ramu ka doodh 20 litre bechna hai',
    'sabka hisaab kar do', 'kal kitna doodh jaana hai', 'wapas lo']) {
    assert.equal(parseBazaar(text, { now, customers, openPosts }), null, text);
  }
  assert.equal(parseBazaar('das litre diya', { now, customers, openPosts: [] }), null);
});

test('every sentence already in the khata tests still goes to the khata, even for an empty khata', () => {
  let checked = 0;
  for (const file of readdirSync(import.meta.dirname).filter((f) => f.endsWith('.js') && !/^(?:ai-help|bazaar|voice-router|trade|app-voice|vendors|agents|customer-portal)/.test(f))) {
    for (const [, a, b, c] of readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/'([^'\n]{6,})'|"([^"\n]{6,})"|`([^`\n]{6,})`/g)) {
      checked += 1;
      assert.equal(parseBazaar(a || b || c, { now, customers: [], openPosts: [] }), null, a || b || c);
    }
  }
  assert.ok(checked > 1000);
});

test('a Bazaar sentence stays in the Bazaar whatever the grahaks are called', () => {
  const names = `Kallu Kalu Subhash Raja Rama Rana Ravi Rahul Rajesh Ramesh Suresh Mahesh Dinesh Naresh Mukesh Rakesh Shyam Sham Amit Ajay Vijay Sanjay Anil Sunil Anita Sunita Kavita Savita
    Babita Geeta Seeta Sita Meena Reena Teena Leena Veena Neena Diya Riya Priya Jaya Maya Chaya Kiran Karan Karim Arun Varun Tarun Kamal Vimal Milan Mohan Sohan Rohan Gopal Bhola Bholu Golu Sonu Monu
    Tinku Pinku Chintu Pintu Bittu Guddu Pappu Lalu Kaka Baba Bala Asha Usha Nisha Disha Tara Hari Giri Mani Rani Roop Deep Sandeep Kuldeep Pradeep Balbir Ranbir Baljit Harjeet Manjeet Gurdeep Satish
    Harish Girish Manish Ashish Nitin Vipin Sachin Pavan Deva Dev Beena Becharam Bikram Vikram Lakhan Madan Chaman Aman Raman Naman Saman Daya Gaurav Saurabh Litu Dudhnath Postman Lila Lata Mala Kala Bina Hema Rekha Seema Reema Neha Neeta Mita`.split(/\s+/);
  const sentences = ['bazaar mein 20 litre doodh bechna hai kal tak', 'Kal subah aath baje tak 15 litre gaay ka doodh chahiye', 'kaun doodh bech raha hai', 'mere paas 20 litre doodh bacha hai aaj shaam tak',
    'aath litre bik gaya', 'meri post rok do', 'meri post mein kitna bacha', 'fat 6 rate 60 20 litre doodh bechna hai kal tak', 'do ghante mein 20 litre doodh chahiye', 'sab doodh bik gaya',
    'कल सुबह आठ बजे तक 15 लीटर गाय का दूध चाहिए', 'मेरे पास 20 लीटर दूध बचा है बेचना है', 'कौन दूध बेच रहा है', 'मेरी पोस्ट रोक दो', 'bhains ka doodh kahan milega', 'bazaar chhodo'];
  const wrong = [];
  for (const text of sentences) {
    const plain = parseBazaar(text, { now, customers: [], openPosts }).intent;
    for (const name of names) {
      const got = parseBazaar(text, { now, customers: [{ id: 1, name }], openPosts })?.intent;
      if (got !== plain) wrong.push(`${name}: ${text} -> ${got}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('a named grahak always means the khata, even beside "bazaar", "post" or a name that looks like a verb', () => {
  const people = ['Ramu', 'Amit', 'Sunita', 'Karan', 'Karim', 'Milan', 'Diya', 'Kallu', 'Subhash'].map((name, id) => ({ id, name }));
  for (const text of ['Bazaar wale Ramu ka doodh band karo', 'बाज़ार वाले रामू का दूध बंद करो', 'market wale Amit ka doodh band karo', 'Post office wali Sunita ka rate 65 kar do', 'post office wali Sunita ka doodh phir se chalu karo',
    'Karan ke ghar kal 5 litre doodh chahiye', 'Karan ko 5 litre doodh chahiye', 'Milan ko 2 litre doodh diya', 'Diya ko 2 litre doodh diya', 'Kallu ko kal 3 litre doodh chahiye', 'Subhash ko 5 litre diya', 'Rames ko 8 litre bik gaya Ramu']) {
    assert.equal(parseBazaar(text, { now, customers: people, openPosts }), null, text);
  }
});

test('household needs without a name do not become public posts', () => {
  for (const text of ['kal 2 litre zyada chahiye', 'aadha litre doodh aur chahiye', 'Sharma ji ke yahan 2 litre doodh chahiye kal', 'naya grahak jodo Bazaar Road wale Sharma ji 2 litre', 'Bazaar wale Mohit ka doodh band karo']) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.ok(got === null || got.intent === 'bazaar_which', `${text} -> ${got?.intent}`);
  }
  for (const text of ['किसको दूध चाहिए कल', 'kal kisko doodh chahiye']) assert.equal(parseBazaar(text, { now, customers, openPosts }).intent, 'bazaar_which', text);
});

test('numbers are heard whole: hundreds, halves, points and clock times, in both scripts', () => {
  const litres = [['साढ़े सात लीटर दूध बेचना है', 7500], ['sadhe teen sau litre doodh bechna hai', 350_000], ['paune do sau litre doodh bechna hai', 175_000], ['dedh sau litre doodh bechna hai', 150_000], ['dhai sau litre doodh bechna hai', 250_000],
    ['sau litre doodh bechna hai', 100_000], ['सौ लीटर दूध बेचना है', 100_000], ['ek sau pachas litre doodh bechna hai', 150_000], ['sava do litre doodh bechna hai', 2250], ['dedh hazaar litre doodh bechna hai', 1_500_000], ['20 litre fat 6 bechna hai', 20_000]];
  for (const [text, ml] of litres) assert.equal(parseBazaar(text, { now, customers, openPosts }).ml, ml, text);
  for (const [text, fat] of [['20 litre doodh bechna hai साढ़े छह फैट', 6.5], ['20 litre doodh bechna hai 6 point 5 fat', 6.5], ['20 litre doodh bechna hai 6.5 fat', 6.5], ['10 litre fat 6 doodh bechna hai', 6]]) assert.equal(parseBazaar(text, { now, customers, openPosts }).fat, fat, text);
  assert.equal(parseBazaar('20 litre doodh bechna hai sadhe pachpan rupaye', { now, customers, openPosts }).pricePaise, 5550);
  for (const [text, until] of [['20 litre doodh bechna hai kal साढ़े आठ बजे तक', '12-15T08:30'], ['20 litre doodh bechna hai kal subah 8:30 tak', '12-15T08:30'], ['20 litre doodh bechna hai kal subah 8.30 baje tak', '12-15T08:30'],
    ['20 litre doodh chahiye dedh ghante mein', '12-14T11:30'], ['aaj shaam ka 20 litre doodh bechna hai kal subah tak', '12-15T10:00'], ['20 litre doodh bechna hai budhvar shaam tak', '12-16T20:00']]) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.equal(india(got.expiresAt), until, text);
    assert.equal(got.ml, 20_000, text);
  }
});

test('more ways to say sell, buy and change', () => {
  for (const [text, direction] of [['mujhe 15 litre doodh chaiye kal subah tak', 'buy'], ['15 litre doodh chahiyen kal subah tak', 'buy'], ['20 litre doodh bechunga kal subah tak', 'sell'], ['20 litre doodh kharidunga', 'buy'],
    ['mere paas 50 litre doodh extra hai bechna hai', 'sell'], ['मेरे पास 5 लीटर एक्स्ट्रा दूध है बेचना है', 'sell']]) {
    const got = parseBazaar(text, { now, customers, openPosts });
    assert.equal(got?.intent, 'bazaar_post', text);
    assert.equal(got.direction, direction, text);
  }
  assert.equal(parseBazaar('meri post mein 5 litre badha do', { now, customers, openPosts }).by, 1);
  assert.equal(parseBazaar('मेरी पोस्ट में पांच लीटर बढ़ा दो', { now, customers, openPosts }).by, 1);
  assert.equal(parseBazaar('meri post mein 5 litre kam karo', { now, customers, openPosts }).by, -1);
  assert.equal(parseBazaar('meri post badha kar 35 litre kar do', { now, customers, openPosts }).by, 0);
  assert.equal(parseBazaar('meri post ka rate hata do', { now, customers, openPosts }).intent, 'bazaar_edit');
  assert.equal(parseBazaar('meri 20 litre wali post hata do', { now, customers, openPosts }).intent, 'bazaar_hold');
});

test('a person this khata does not know is still heard as a person', () => {
  for (const name of ['Suresh', 'Kishan', 'Sabina', 'Hamid', 'Batra', 'Bechan', 'Karan', 'Milan', 'Surendra', 'Mujeeb', 'Sharma ji', 'Mohit', 'मोहित', 'सुरेश', 'किशन']) {
    const ko = /[a-z]/i.test(name) ? 'ko 20 litre doodh bechna hai' : 'को 20 लीटर दूध बेचना है';
    assert.equal(parseBazaar(`${name} ${ko}`, { now, customers, openPosts }).intent, 'bazaar_which', name);
  }
});
