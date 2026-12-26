import React, { useState } from 'react';
import { api } from '../api/backend.js';

export default function LoginForm({ onLogin }) {
  const [mode, setMode] = useState('login'); // login | signup
  const [form, setForm] = useState({ email: '', password: '', name: '', city: 'Bengaluru', diet: 'veg', allergens: '', budget: 500, address: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
  const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      let res;
      if (mode === 'login') {
        res = await api.login({ email: form.email, password: form.password });
      } else {
        res = await api.signup({
          email: form.email, password: form.password, name: form.name,
          city: form.city, diet: form.diet, address: form.address,
          allergens: form.allergens ? form.allergens.split(',').map(a => a.trim()).filter(Boolean) : [],
          budget: parseInt(form.budget)
        });
      }
      onLogin(res.token);
    } catch (err) {
      setError(err.message || 'Something went wrong');
    } finally {
      setLoading(false);
    }
  }

  function set(field, value) { setForm(f => ({ ...f, [field]: value })); }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-header">
          <div className="login-logo">🧞</div>
          <h1>Twiggy Genie</h1>
          <p>Order food with AI — from any assistant</p>
        </div>

        <div className="tab-switcher">
          <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Login</button>
          <button className={mode === 'signup' ? 'active' : ''} onClick={() => setMode('signup')}>Sign Up</button>
        </div>

        <form onSubmit={handleSubmit} className="login-form">
          {mode === 'signup' && (
            <div className="form-group">
              <label>Full Name</label>
              <input type="text" placeholder="Your name" value={form.name} onChange={e => set('name', e.target.value)} required />
            </div>
          )}
          <div className="form-group">
            <label>Email</label>
            <input type="email" placeholder="you@example.com" value={form.email} onChange={e => set('email', e.target.value)} required />
          </div>
          <div className="form-group">
            <label>Password</label>
            <input type="password" placeholder="••••••••" value={form.password} onChange={e => set('password', e.target.value)} required />
          </div>

          {mode === 'signup' && (
            <>
              <div className="form-row">
                <div className="form-group">
                  <label>City</label>
                  <select value={form.city} onChange={e => set('city', e.target.value)}>
                    {CITIES.map(c => <option key={c}>{c}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label>Diet</label>
                  <select value={form.diet} onChange={e => set('diet', e.target.value)}>
                    {DIETS.map(d => <option key={d}>{d}</option>)}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label>Allergens <span className="hint">(comma-separated: peanut, dairy, gluten)</span></label>
                <input type="text" placeholder="peanut, dairy" value={form.allergens} onChange={e => set('allergens', e.target.value)} />
              </div>
              <div className="form-group">
                <label>Delivery address</label>
                <input type="text" placeholder="House, street, area" value={form.address} onChange={e => set('address', e.target.value)} required />
              </div>
              <div className="form-group">
                <label>Default Budget (₹)</label>
                <input type="number" value={form.budget} onChange={e => set('budget', e.target.value)} min={100} max={5000} />
              </div>
            </>
          )}

          {error && <div className="error-msg">⚠️ {error}</div>}

          <button type="submit" className="submit-btn" disabled={loading}>
            {loading ? '...' : mode === 'login' ? 'Login' : 'Create Account'}
          </button>
        </form>

        {mode === 'login' && (
          <div className="demo-hint">
            <strong>Demo:</strong> Sign up with any email, or use the <code>POST /api/eval/token</code> endpoint for test tokens.
          </div>
        )}
      </div>
    </div>
  );
}
