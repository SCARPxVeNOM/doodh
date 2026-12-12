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
  for (const file of readdirSync(import.meta.dirname).filter((f) => f.endsWith('.js') && !/^(?:bazaar|voice-router)/.test(f))) {
    for (const [, a, b, c] of readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/'([^'\n]{6,})'|"([^"\n]{6,})"|`([^`\n]{6,})`/g)) {
      checked += 1;
      assert.equal(parseBazaar(a || b || c, { now, customers: [], openPosts: [] }), null, a || b || c);
    }
  }
  assert.ok(checked > 1000);
});
