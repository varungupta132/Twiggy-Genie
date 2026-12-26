// Voice input arrives in Devanagari. Map the words that matter to safety and confirmation to Roman.
const WORDS = [['ऑर्डर','order'],['आर्डर','order'],['कन्फर्म','confirm'],['कर दो','kar do'],['करदो','kar do'],['ठीक है','theek hai'],['हाँ','haan'],['हां','haan'],['यस','yes'],
  ['नहीं','nahi'],['मत','mat'],['रुको','ruk'],['कैंसल','cancel'],['के अंदर','ke andar'],['अंदर','andar'],['बजट','budget'],['मिनट','min'],['मूंगफली','peanut'],['मूँगफली','peanut'],['दूध','dairy'],['डेयरी','dairy'],['अंडा','egg'],['अंडे','egg'],['गेहूं','gluten'],['सोया','soy'],['काजू','tree nut'],['बादाम','tree nut'],['झींगा','shellfish'],['से एलर्जी','allergy'],['एलर्जी','allergy'],['बिना','without'],['जैन','jain'],['शाकाहारी','vegetarian'],['रुपये','rs'],['रुपए','rs'],['जी','ji']];
const romanize = t => WORDS.reduce((s, [a, b]) => s.split(a).join(` ${b} `), String(t || '')).replace(/[।]/g, '.').replace(/\s+/g, ' ').trim();
module.exports = { romanize };
