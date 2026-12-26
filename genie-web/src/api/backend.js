const BASE = '/api';

function getToken() {
  return localStorage.getItem('twiggy_token');
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    }
  });
  const data = await res.json().catch(() => ({ error: 'Non-JSON response' }));
  if (!res.ok) throw { status: res.status, message: data.error || 'API Error', data };
  return data;
}

export const api = {
  // Auth
  signup: (body) => apiFetch('/auth/signup', { method: 'POST', body: JSON.stringify(body) }),
  login: (body) => apiFetch('/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  profile: () => apiFetch('/auth/profile'),

  // Restaurants
  searchRestaurants: (params = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([,v]) => v != null && v !== ''))).toString();
    return apiFetch(`/restaurants${qs ? '?' + qs : ''}`);
  },
  getRestaurant: (id) => apiFetch(`/restaurants/${id}`),
  getMenu: (id, params = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([,v]) => v != null && v !== ''))).toString();
    return apiFetch(`/restaurants/${id}/menu${qs ? '?' + qs : ''}`);
  },

  // Cart
  getCart: () => apiFetch('/cart'),
  addToCart: (dish_id, quantity = 1) => apiFetch('/cart/items', { method: 'POST', body: JSON.stringify({ dish_id, quantity }) }),
  updateCartItem: (itemId, quantity) => apiFetch(`/cart/items/${itemId}`, { method: 'PUT', body: JSON.stringify({ quantity }) }),
  removeCartItem: (itemId) => apiFetch(`/cart/items/${itemId}`, { method: 'DELETE' }),
  clearCart: () => apiFetch('/cart', { method: 'DELETE' }),

  // Orders
  previewOrder: () => apiFetch('/orders/preview', { method: 'POST', body: '{}' }),
  placeOrder: (confirmation_id, delivery_address) => apiFetch('/orders/place', { method: 'POST', body: JSON.stringify({ confirmation_id, delivery_address }) }),
  getOrders: () => apiFetch('/orders'),
  trackOrder: (id) => apiFetch(`/orders/${id}`),
  cancelOrder: (id) => apiFetch(`/orders/${id}/cancel`, { method: 'POST', body: '{}' }),

  // Genie agent — real LLM (backend routes to Gemini; backend drives MCP tools)
  genieChat: (message, reset = false) =>
    apiFetch('/genie/chat', { method: 'POST', body: JSON.stringify({ message, reset }) }),
  genieHistory: () => apiFetch('/genie/history'),
  genieReset: () => apiFetch('/genie/chat', { method: 'DELETE' }),

  // Context (time + weather)
  getContext: () => apiFetch('/context'),

  // Group orders
  createGroup: (name = 'Group Order') => apiFetch('/group/create', { method: 'POST', body: JSON.stringify({ name }) }),
  joinGroup: (sessionId) => apiFetch(`/group/${sessionId}/join`, { method: 'POST', body: '{}' }),
  addToGroup: (sessionId, dish_id, quantity = 1) => apiFetch(`/group/${sessionId}/add`, { method: 'POST', body: JSON.stringify({ dish_id, quantity }) }),
  getGroup: (sessionId) => apiFetch(`/group/${sessionId}`),
  checkoutGroup: (sessionId) => apiFetch(`/group/${sessionId}/checkout`, { method: 'POST', body: '{}' }),
};
