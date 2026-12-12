// Is a reply to "Sahi hai?" a yes, a no, or something new? Plain TypeScript, so the tests can load it too.
// Whole words only: "hai" is not "haan", "November" is not "no". A reply longer than a few words, or one
// with "lekin / par", is a correction or a new instruction, so it is sent back to the parser instead.
// Other Indian languages (heard when the AI backup is on) have their own short replies below.
const YES = new Set(['haan', 'han', 'haa', 'ha', 'haanji', 'hanji', 'ji', 'yes', 'yeah', 'yup', 'ok', 'okay', 'theek', 'thik', 'sahi', 'save', 'confirm', 'bilkul', 'done',
  'हाँ', 'हां', 'हा', 'जी', 'ठीक', 'सही', 'सेव', 'ओके', 'बिल्कुल', 'बिलकुल',
  'बरोबर', // Marathi: right
  'হ্যাঁ', 'হাঁ', 'ঠিক', 'আচ্ছা', // Bengali
  'ஆமா', 'ஆம்', 'சரி', // Tamil
  'అవును', 'సరే', // Telugu
  'હા', 'બરાબર', // Gujarati
  'ಹೌದು', 'ಸರಿ', // Kannada
  'അതെ', 'ശരി', // Malayalam
  'ਹਾਂ', 'ਹਾਂਜੀ', 'ਠੀਕ', // Punjabi
]);
// Marathi "हो" (yes) is also Hindi "ho" ("band karna ho"), so it counts only as a reply of one or two words.
const YES_ALONE = new Set(['हो', 'होय']);
const YES_PHRASES = ['kar do', 'kardo', 'कर दो', 'कर दीजिए', 'kar dijiye', 'save karo', 'सेव करो'];
const NO = new Set(['nahi', 'nahin', 'nhi', 'no', 'nope', 'cancel', 'galat', 'mat', 'ruko', 'नहीं', 'नही', 'गलत', 'कैंसल', 'रुको', 'मत',
  'नाही', 'नको', // Marathi
  'না', 'নাহ', 'ভুল', // Bengali
  'இல்லை', 'வேண்டாம்', 'தவறு', // Tamil
  'కాదు', 'వద్దు', 'లేదు', 'తప్పు', // Telugu
  'ના', 'નહીં', 'ખોટું', // Gujarati
  'ಇಲ್ಲ', 'ಬೇಡ', 'ತಪ್ಪು', // Kannada
  'ഇല്ല', 'വേണ്ട', 'തെറ്റ്', // Malayalam
  'ਨਹੀਂ', 'ਨਾ', 'ਗਲਤ', // Punjabi
]);
const NO_PHRASES = ['rehne do', 'rahne do', 'रहने दो', 'mat karo', 'मत करो'];
const BUT = new Set(['lekin', 'par', 'magar', 'but', 'लेकिन', 'पर', 'मगर',
  'पण', 'কিন্তু', 'ஆனால்', 'కానీ', 'પણ', 'પરંતુ', 'ಆದರೆ', 'പക്ഷേ', 'ਪਰ', 'ਲੇਕਿਨ']);

export function yesNo(text: string): 'yes' | 'no' | null {
  const words = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 5 || words.some((w) => BUT.has(w))) return null;
  const joined = ` ${words.join(' ')} `;
  if (words.some((w) => NO.has(w)) || NO_PHRASES.some((p) => joined.includes(` ${p} `))) return 'no';
  if (words.some((w) => YES.has(w)) || YES_PHRASES.some((p) => joined.includes(` ${p} `))) return 'yes';
  if (words.length <= 2 && words.some((w) => YES_ALONE.has(w))) return 'yes';
  return null;
}
