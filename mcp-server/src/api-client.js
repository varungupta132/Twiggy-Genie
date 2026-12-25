/**
 * Thin HTTP client that calls the Twiggy Commerce API.
 * All MCP tools proxy through here — the commerce API owns all business logic.
 */

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:3001';

async function apiFetch(path, options = {}, bearerToken) {
  const url = `${BACKEND_URL}${path}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
    ...options.headers
  };

  const res = await fetch(url, { ...options, headers });
  const body = await res.json().catch(() => ({ error: 'Non-JSON response from backend' }));

  if (!res.ok) {
    const err = new Error(body.error || `API error ${res.status}`);
    err.statusCode = res.status;
    err.body = body;
    throw err;
  }

  return body;
}

function apiGet(path, token) {
  return apiFetch(path, { method: 'GET' }, token);
}

function apiPost(path, data, token) {
  return apiFetch(path, { method: 'POST', body: JSON.stringify(data) }, token);
}

function apiPut(path, data, token) {
  return apiFetch(path, { method: 'PUT', body: JSON.stringify(data) }, token);
}

function apiDelete(path, token) {
  return apiFetch(path, { method: 'DELETE' }, token);
}

module.exports = { apiGet, apiPost, apiPut, apiDelete };
