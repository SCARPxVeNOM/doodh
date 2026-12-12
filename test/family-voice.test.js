import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFamily } from '../server/family-voice.js';

test('family sentences are understood in Hinglish and Hindi script', () => {
  for (const [text, intent, name, phone] of [
    ['Parivaar mein Suresh ko jodo, number 98765 43212', 'family_add', 'Suresh', '9876543212'],
    ['parivar mein mere bete Suresh Kumar ko add karo', 'family_add', 'Suresh Kumar', null],
    ['परिवार में सुरेश को जोड़ो नंबर 98765 43212', 'family_add', 'Suresh', '9876543212'],
    ['Parivaar mein Suresh ko jodo +91 98765 43212', 'family_add', 'Suresh', '9876543212'],
    ['family mein jodo', 'family_add', null, null],
    ['Suresh ko app se hatao', 'family_remove', 'Suresh', undefined],
    ['सुरेश को ऐप से हटाओ', 'family_remove', 'Suresh', undefined],
    ['सुरेश को एप से हटाओ', 'family_remove', 'Suresh', undefined],
    ['सुरेश को आप से हटाओ', 'family_remove', 'Suresh', undefined], // how the mic may write "app"
    ['Suresh ko parivaar se hatao', 'family_remove', 'Suresh', undefined],
    ['sab phone se log out karo', 'family_logout', undefined, undefined],
    ['सब फोन से लॉगआउट करो', 'family_logout', undefined, undefined],
  ]) {
    const command = parseFamily(text);
    assert.deepEqual([command?.intent, command?.name, command?.phone], [intent, name, phone], text);
  }
});

test('khata sentences are left alone, even for a household called Parivaar', () => {
  for (const text of [
    'Sharma Parivaar ko 1 litre extra diya', 'Sharma parivaar mein 1 litre extra jodo',
    'शर्मा परिवार में एक लीटर दूध जोड़ो', 'Sharma parivaar se 500 rupaye aaye',
    'Naya grahak jodo naam Suresh, 1 litre subah, 60 rupaye litre', 'Suresh ko hatao', 'abhi wala wapas lo', 'logout karo', '',
  ]) assert.equal(parseFamily(text), null, text);
});
