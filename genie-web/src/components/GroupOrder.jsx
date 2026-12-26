import React, { useState, useEffect } from 'react';
import { api } from '../api/backend.js';

// ── Group Order Panel ─────────────────────────────────────────────────────────
export default function GroupOrder({ user, onCheckout, onClose }) {
  const [session, setSession]   = useState(null);
  const [loading, setLoading]   = useState(false);
  const [copied, setCopied]     = useState(false);
  const [error, setError]       = useState('');

  const shareUrl = session ? `${window.location.origin}/join/${session.id}` : '';

  async function createSession() {
    setLoading(true); setError('');
    try {
      const s = await api.createGroup('Group Order');
      const full = await api.getGroup(s.session_id);
      setSession(full);
    } catch (e) { setError(e.message || 'Failed to create group'); }
    setLoading(false);
  }

  async function refresh() {
    if (!session) return;
    try { setSession(await api.getGroup(session.id)); } catch {}
  }

  async function checkout() {
    if (!session) return;
    setLoading(true);
    try {
      await api.checkoutGroup(session.id);
      onCheckout && onCheckout();
      onClose && onClose();
    } catch (e) { setError(e.message || 'Checkout failed'); }
    setLoading(false);
  }

  function copyLink() {
    navigator.clipboard.writeText(shareUrl).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    });
  }

  const isOwner = session && user && session.owner_id === user.id;
  const totalItems = session?.cart_items?.length || 0;

  return (
    <div className="group-panel">
      <div className="group-panel-header">
        <span>👥 Group Order</span>
        <button className="close-btn" onClick={onClose}>✕</button>
      </div>

      {!session ? (
        <div className="group-create">
          <p>Invite doston ko ek shared order mein! Sab apne items add karo, fir ek saath checkout karo. 🎉</p>
          <button className="primary-btn" onClick={createSession} disabled={loading}>
            {loading ? '⏳ Creating…' : '➕ Start Group Order'}
          </button>
          {error && <div className="error-msg">{error}</div>}
        </div>
      ) : (
        <div className="group-active">
          {/* Share link */}
          <div className="share-section">
            <div className="share-label">🔗 Share this link with friends:</div>
            <div className="share-link-row">
              <input className="share-input" readOnly value={shareUrl} />
              <button className="copy-btn" onClick={copyLink}>
                {copied ? '✅ Copied!' : '📋 Copy'}
              </button>
            </div>
          </div>

          {/* Members */}
          <div className="group-members">
            <div className="section-label">👥 Members ({session.members?.length || 0})</div>
            {(session.members || []).map((m, i) => (
              <div key={i} className="member-chip">
                {m.name === session.owner_name ? '👑 ' : '👤 '}{m.name}
                {m.user_id === user?.id ? ' (you)' : ''}
              </div>
            ))}
          </div>

          {/* Items */}
          <div className="group-items">
            <div className="section-label">
              🛒 Items ({totalItems}) · ₹{session.total_amount || 0}
              <button className="refresh-btn" onClick={refresh} title="Refresh">🔄</button>
            </div>
            {totalItems === 0 && <div className="empty-msg">Koi items nahi — dosto se items add karwao!</div>}
            {(session.cart_items || []).map((item, i) => (
              <div key={i} className="group-item-row">
                <span className="item-name">{item.dish_name}</span>
                <span className="item-qty">×{item.quantity}</span>
                <span className="item-price">₹{(item.unit_price * item.quantity).toFixed(0)}</span>
                <span className="item-by">— {item.added_by}</span>
              </div>
            ))}
          </div>

          {/* Checkout (owner only) */}
          {isOwner && totalItems > 0 && (
            <button className="checkout-btn" onClick={checkout} disabled={loading}>
              {loading ? '⏳ Merging…' : `🛒 Checkout together (${totalItems} items · ₹${session.total_amount})`}
            </button>
          )}
          {!isOwner && <div className="owner-note">Sirf owner ({session.owner_name}) checkout kar sakta hai</div>}
          {error && <div className="error-msg">{error}</div>}
        </div>
      )}
    </div>
  );
}

// ── Join Banner (shows when URL is /join/:id) ─────────────────────────────────
export function GroupJoinBanner({ sessionId, user, onJoined }) {
  const [session, setSession] = useState(null);
  const [joining, setJoining] = useState(false);
  const [joined,  setJoined]  = useState(false);
  const [error,   setError]   = useState('');

  useEffect(() => {
    api.getGroup(sessionId).then(setSession).catch(e => setError(e.message));
  }, [sessionId]);

  async function join() {
    setJoining(true);
    try {
      const s = await api.joinGroup(sessionId);
      setSession(s); setJoined(true);
      onJoined && onJoined(s);
    } catch (e) { setError(e.message || 'Failed to join'); }
    setJoining(false);
  }

  if (!session && !error) return <div className="join-banner">⏳ Loading group session…</div>;
  if (error) return <div className="join-banner join-error">❌ {error}</div>;

  const alreadyMember = session.members?.some(m => m.user_id === user?.id);

  return (
    <div className="join-banner">
      <span className="join-icon">👥</span>
      <div className="join-info">
        <strong>{session.owner_name}</strong> ne group order banaya hai!
        <span className="join-members"> {session.members?.length || 0} members already joined</span>
      </div>
      {!alreadyMember && !joined && (
        <button className="join-btn" onClick={join} disabled={joining}>
          {joining ? '⏳' : '🤝 Join Group Order'}
        </button>
      )}
      {(alreadyMember || joined) && <span className="joined-tag">✅ Joined!</span>}
    </div>
  );
}
