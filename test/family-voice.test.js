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
    ['परिवार में मेरी पत्नी सुनीता को जोड़ो', 'family_add', 'Suneetaa', null],
    ['Parivaar mein jodo Suresh ko', 'family_add', 'Suresh', null],
    ['Please Suresh ko parivaar mein add kar do', 'family_add', 'Suresh', null],
    ['Parivaar mein Suresh jodo', 'family_add', 'Suresh', null],
    ['parivaar mein Maa ko jodo', 'family_add', 'Maa', null],
    ['Parivaar mein Meera Devi ko jodo', 'family_add', 'Meera Devi', null],
    ['Parivaar mein Roopa ko jodo', 'family_add', 'Roopa', null],
    ['फैमिली में सुरेश को ऐड करो', 'family_add', 'Suresh', null],
    ['hatao Suresh ko app se', 'family_remove', 'Suresh', undefined],
    ['Suresh Verma ko app se delete karo', 'family_remove', 'Suresh Verma', undefined],
    ['Suresh ko application se hatao', 'family_remove', 'Suresh', undefined],
    ['Suresh ko app mein se nikalo', 'family_remove', 'Suresh', undefined],
    ['Suresh ko app se band karo', 'family_remove', 'Suresh', undefined],
    ['Suresh app se hatao', 'family_remove', 'Suresh', undefined],
    ['सुरेश को ऍप से हटाओ', 'family_remove', 'Suresh', undefined],
    ['सुरेश को ऐप से रिमूव करो', 'family_remove', 'Suresh', undefined],
    ['सभी फोन से लॉग आउट करो', 'family_logout', undefined, undefined],
    ['सारे मोबाइल से लॉग आउट', 'family_logout', undefined, undefined],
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
    'शर्मा परिवार में दो लीटर जोड़ो', 'शर्मा परिवार में कल दो लीटर और जोड़ो', 'शर्मा परिवार में 500 रुपए जोड़ो',
    'Sharma parivaar mein 500 rupiya jodo', 'Sharma parivaar mein 500 jodo', 'Sharma parivaar mein paanch sau jodo',
    'Sharma parivaar se kal ka 500 hatao', 'Sharma parivaar se kal wali entry hatao', 'app se Ramesh ka hisaab nikalo',
    'app se Ramesh ko bill bhejo', 'app se kal wali entry hatao',
    'Naya grahak jodo naam Suresh, 1 litre subah, 60 rupaye litre', 'Suresh ko hatao', 'abhi wala wapas lo', 'logout karo', '',
  ]) assert.equal(parseFamily(text), null, text);
});
