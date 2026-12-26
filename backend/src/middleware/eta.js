// ETA of one dish for one user: prep time + distance at 20 km/h (3 min per km, at least 5).
function dishEta(address, restaurant, prep) {
  let a; try { a = typeof address === 'string' ? JSON.parse(address) : address; } catch {}
  if (!a?.lat || !a?.lng) return prep + 25;
  const rad = x => x * Math.PI / 180;
  const h = Math.sin(rad(restaurant.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(restaurant.lat)) * Math.sin(rad(restaurant.lng - a.lng) / 2) ** 2;
  return prep + Math.max(5, Math.round(12742 * Math.asin(Math.sqrt(h)) * 3));
}
module.exports = { dishEta };
