import React, { useState, useEffect } from 'react';
import LoginForm from './components/LoginForm.jsx';
import Chat from './components/Chat.jsx';
import CartPanel from './components/CartPanel.jsx';
import GroupOrder, { GroupJoinBanner } from './components/GroupOrder.jsx';
import { api } from './api/backend.js';

export default function App() {
  const [token, setToken]       = useState(localStorage.getItem('twiggy_token'));
  const [user, setUser]         = useState(null);
  const [cart, setCart]         = useState(null);
  const [showCart, setShowCart] = useState(false);
  const [showGroup, setShowGroup] = useState(false);

  // Detect /join/:sessionId in URL
  const joinMatch = window.location.pathname.match(/^\/join\/([a-f0-9-]{36})$/i);
  const joinSessionId = joinMatch?.[1] || null;

  useEffect(() => {
    if (token) {
      api.profile().then(setUser).catch(() => { localStorage.removeItem('twiggy_token'); setToken(null); });
      api.getCart().then(setCart).catch(() => {});
    }
  }, [token]);

  function handleLogin(newToken) {
    localStorage.setItem('twiggy_token', newToken);
    setToken(newToken);
  }
  function handleLogout() {
    localStorage.removeItem('twiggy_token');
    setToken(null); setUser(null); setCart(null);
  }
  function handleCartUpdate(newCart) { setCart(newCart); }

  if (!token) return <LoginForm onLogin={handleLogin} />;

  return (
    <div className="app-layout">
      <header className="app-header">
        <div className="header-left">
          <span className="logo">🧞 Twiggy Genie</span>
          <span className="tagline">Order food with AI</span>
        </div>
        <div className="header-right">
          {user && (
            <span className="user-info">
              <span className={`diet-badge diet-${user.diet}`}>{user.diet}</span>
              {user.city}
            </span>
          )}
          <button className="group-btn" onClick={() => setShowGroup(!showGroup)} title="Start a group order">
            👥 Group
          </button>
          <button className="cart-btn" onClick={() => setShowCart(!showCart)}>
            🛒 {cart?.item_count > 0 ? <span className="cart-count">{cart.item_count}</span> : null}
            {cart?.total_amount > 0 ? ` ₹${cart.total_amount}` : ' Cart'}
          </button>
          <button className="logout-btn" onClick={handleLogout}>Logout</button>
        </div>
      </header>

      {/* Join banner if /join/:id URL */}
      {joinSessionId && token && (
        <GroupJoinBanner
          sessionId={joinSessionId}
          user={user}
          onJoined={() => { api.getCart().then(setCart).catch(() => {}); }}
        />
      )}

      <div className="main-content">
        <Chat user={user} onCartUpdate={handleCartUpdate} cartItemCount={cart?.item_count || 0} />
        {showCart && (
          <CartPanel
            cart={cart}
            onRefresh={() => api.getCart().then(setCart)}
            onClose={() => setShowCart(false)}
          />
        )}
        {showGroup && (
          <GroupOrder
            user={user}
            onCheckout={() => api.getCart().then(setCart)}
            onClose={() => setShowGroup(false)}
          />
        )}
      </div>
    </div>
  );
}
