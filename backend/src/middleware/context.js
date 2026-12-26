'use strict';
// Time-of-day + weather context for Genie suggestions
// Uses Open-Meteo (free, no API key needed)

const CITY_COORDS = {
  Bengaluru:  { lat: 12.97, lon: 77.59 },
  Mumbai:     { lat: 19.07, lon: 72.87 },
  Delhi:      { lat: 28.61, lon: 77.20 },
  Hyderabad:  { lat: 17.38, lon: 78.47 },
  Chennai:    { lat: 13.08, lon: 80.27 },
  Pune:       { lat: 18.52, lon: 73.85 },
};
const DEFAULT_COORDS = { lat: 12.97, lon: 77.59 };

// WMO weather code → human label
function wmoToCondition(code) {
  if (code === 0)              return 'Clear';
  if (code <= 3)               return 'Cloudy';
  if (code <= 48)              return 'Foggy';
  if (code <= 67)              return 'Rainy';
  if (code <= 77)              return 'Snowy';
  if (code <= 99)              return 'Stormy';
  return 'Clear';
}

// IST time-of-day bucket
function getTimeOfDay() {
  const now = new Date();
  const istHour = (now.getUTCHours() + 5) % 24 + (now.getUTCMinutes() >= 30 ? 0 : 0);
  // simpler: add 5.5h offset
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const h = ist.getUTCHours();
  if (h >= 6  && h < 11) return 'morning';
  if (h >= 11 && h < 15) return 'lunch';
  if (h >= 15 && h < 18) return 'snack';
  if (h >= 18 && h < 23) return 'dinner';
  return 'late night';
}

const TIME_SUGGESTIONS = {
  morning:    [
    { icon: '🥞', label: 'Breakfast combo',    text: 'breakfast combo under 200' },
    { icon: '☕', label: 'Chai & paratha',      text: 'chai and paratha' },
    { icon: '🥗', label: 'Light morning snack', text: 'light veg snack for morning' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
  lunch:      [
    { icon: '🍱', label: 'Full thali',          text: 'full thali under 300' },
    { icon: '🥗', label: 'Light lunch',         text: 'light lunch under 250' },
    { icon: '🌶️', label: 'Spicy veg under ₹300', text: 'something spicy veg under 300' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
  snack:      [
    { icon: '🍟', label: 'Evening snack',       text: 'quick evening snack under 150' },
    { icon: '☕', label: 'Chai time',           text: 'chai and something to eat' },
    { icon: '🌮', label: 'Street food',         text: 'street food snack under 200' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
  dinner:     [
    { icon: '🍛', label: 'Biryani night',       text: 'biryani for dinner' },
    { icon: '🌶️', label: 'Spicy curry',         text: 'spicy curry for dinner' },
    { icon: '🥗', label: 'Light dinner',        text: 'light dinner under 300' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
  'late night': [
    { icon: '🌙', label: 'Late night snack',    text: 'late night quick snack' },
    { icon: '🍕', label: 'Quick bite',          text: 'something quick under 200' },
    { icon: '🍜', label: 'Comfort food',        text: 'comfort food late night' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
};

const WEATHER_OVERRIDES = {
  Rainy:  [
    { icon: '☕', label: 'Hot chai & pakodas',  text: 'hot chai and pakodas' },
    { icon: '🍲', label: 'Hot soup',            text: 'hot soup or dal' },
    { icon: '🌶️', label: 'Spicy veg under ₹300', text: 'something spicy veg under 300' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
  Stormy: [
    { icon: '☕', label: 'Hot chai & pakodas',  text: 'hot chai and pakodas' },
    { icon: '🍲', label: 'Comfort food',        text: 'hot comfort food' },
    { icon: '🌶️', label: 'Spicy something',    text: 'something spicy and warm' },
    { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
  ],
};

// Cache weather per city for 15 minutes
const weatherCache = new Map();

async function fetchWeather(city) {
  const coords = CITY_COORDS[city] || DEFAULT_COORDS;
  const cacheKey = city;
  const cached = weatherCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 15 * 60 * 1000) return cached.data;

  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,weathercode&timezone=Asia%2FKolkata`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const temp = Math.round(json.current?.temperature_2m ?? 28);
    const code = json.current?.weathercode ?? 0;
    const condition = wmoToCondition(code);
    const data = { temp, condition };
    weatherCache.set(cacheKey, { ts: Date.now(), data });
    return data;
  } catch (e) {
    // Fallback: no weather data
    return { temp: null, condition: null };
  }
}

async function getTimeWeatherContext(city = 'Bengaluru') {
  const timeOfDay = getTimeOfDay();
  const { temp, condition } = await fetchWeather(city);

  // Pick suggestion chips: weather overrides if bad weather
  let suggestions = TIME_SUGGESTIONS[timeOfDay] || TIME_SUGGESTIONS.dinner;
  if (condition && WEATHER_OVERRIDES[condition]) {
    suggestions = WEATHER_OVERRIDES[condition];
  }
  // If hot (>35°C), override
  if (temp !== null && temp > 35) {
    suggestions = [
      { icon: '🥤', label: 'Cold drink + snack',  text: 'cold drinks and light snack' },
      { icon: '🍦', label: 'Something cold',      text: 'cold dessert or ice cream' },
      { icon: '🥗', label: 'Light salad',         text: 'light salad or fruit bowl' },
      { icon: '🛒', label: 'View my cart',        text: 'show my cart' },
    ];
  }

  const conditionText = condition
    ? `${temp !== null ? temp + '°C, ' : ''}${condition}`
    : null;

  return { timeOfDay, temp, condition, conditionText, suggestions, city };
}

module.exports = { getTimeWeatherContext };
