import React, { useState, useRef, useEffect, useCallback } from 'react';
import ToolCallBlock from './ToolCallBlock.jsx';
import { api } from '../api/backend.js';

// ── Simple markdown renderer (bold, code, newline) ───────────────────────────
function MD({ text }) {
  if (!text) return null;
  return (
    <div className="md-text">
      {text.split('\n').map((line, i) => {
        const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
        return (
          <div key={i}>
            {parts.map((p, j) => {
              if (p.startsWith('**') && p.endsWith('**')) return <strong key={j}>{p.slice(2, -2)}</strong>;
              if (p.startsWith('`')  && p.endsWith('`'))  return <code key={j}>{p.slice(1, -1)}</code>;
              return p;
            })}
          </div>
        );
      })}
    </div>
  );
}

// ── Order status banner (polls /api/orders/:id) ───────────────────────────────
const STATUS_EMOJI = { PLACED:'📝', ACCEPTED:'✅', PREPARING:'👨‍🍳', OUT_FOR_DELIVERY:'🛵', DELIVERED:'🎉', CANCELLED:'❌' };
const STATUS_STEPS = ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];

function OrderBanner({ orderId, onDone }) {
  const [status, setStatus] = useState('PLACED');
  const [blink, setBlink]   = useState(false);

  useEffect(() => {
    const poll = setInterval(async () => {
      try {
        const d = await api.trackOrder(orderId);
        if (d.status !== status) { setStatus(d.status); setBlink(true); setTimeout(() => setBlink(false), 1500); }
        if (d.status === 'DELIVERED' || d.status === 'CANCELLED') { clearInterval(poll); setTimeout(onDone, 5000); }
      } catch { /* ignore */ }
    }, 8000);
    return () => clearInterval(poll);
  }, [orderId, status, onDone]);

  const idx = STATUS_STEPS.indexOf(status);
  const pct = idx < 0 ? 0 : Math.round((idx / (STATUS_STEPS.length - 1)) * 100);

  return (
    <div className={`order-banner ${status === 'DELIVERED' || status === 'CANCELLED' ? 'done' : ''} ${blink ? 'blink' : ''}`}>
      <span className="ob-icon">{STATUS_EMOJI[status] || '📦'}</span>
      <div className="ob-info">
        <span className="ob-title">Order <code>{orderId.slice(0, 8)}…</code></span>
        <span className="ob-status">{status.replace(/_/g, ' ')}</span>
      </div>
      <div className="ob-bar"><div className="ob-progress" style={{ width: `${pct}%` }} /></div>
      {(status === 'DELIVERED' || status === 'CANCELLED') && (
        <span className="ob-done" onClick={onDone}>✕</span>
      )}
    </div>
  );
}

// ── Quick suggestion chips ────────────────────────────────────────────────────
const QUICK = [
  { icon: '🌶️', label: 'Spicy veg under ₹300',   text: 'something spicy veg under 300' },
  { icon: '🍗', label: 'Chicken biryani for two', text: 'chicken biryani for two'       },
  { icon: '🥗', label: 'Light Jain lunch',        text: 'light jain lunch'              },
  { icon: '🛒', label: 'View my cart',            text: 'show my cart'                  },
];

export default function Chat({ user, onCartUpdate }) {
  const [messages, setMessages]     = useState([]);
  const [input, setInput]           = useState('');
  const [loading, setLoading]       = useState(false);
  const [activeOrders, setActiveOrders] = useState([]);
  const bottomRef  = useRef(null);
  const inputRef   = useRef(null);
  const userSent   = messages.some(m => m.role === 'user');

  // Welcome message
  useEffect(() => {
    setMessages([{
      id: 'welcome', role: 'assistant',
      text: `Namaste${user?.name ? ` **${user.name}**` : ''}! 🧞 I'm Genie.${user?.diet ? ` I know you eat **${user.diet}**` : ''}${user?.city ? ` and you're in **${user.city}**` : ''}.\n\nTell me what you'd like to eat!`,
      steps: []
    }]);
  }, [user]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  const send = useCallback(async (text) => {
    if (!text?.trim() || loading) return;
    setInput('');
    setLoading(true);

    const typingId = `t-${Date.now()}`;
    const fired = { done: false }; // guard: only finalize once per turn

    setMessages(prev => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', text, steps: [] },
      { id: typingId, role: 'assistant', typing: true, text: '', steps: [], status: 'searching…' }
    ]);

    const patchTyping = (patch) =>
      setMessages(prev => prev.map(m => m.id === typingId ? { ...m, ...patch } : m));

    const finalize = (patch) => {
      if (fired.done) return;
      fired.done = true;
      patchTyping({ typing: false, status: null, ...patch });
    };

    try {
      const token = localStorage.getItem('twiggy_token');
      const res = await fetch('/api/genie/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: text })
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw { status: res.status, message: j.error || `HTTP ${res.status}` };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const liveSteps = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
          let ev = null, dataRaw = null;
          for (const line of frame.split('\n')) {
            if (line.startsWith('event: ')) ev = line.slice(7).trim();
            else if (line.startsWith('data: ')) dataRaw = line.slice(6);
          }
          if (!ev || !dataRaw) continue;
          let data; try { data = JSON.parse(dataRaw); } catch { continue; }

          if (ev === 'status' && data?.status) patchTyping({ status: data.status });
          else if (ev === 'tool' && data?.tool) {
            liveSteps.push(data);
            patchTyping({ steps: [...liveSteps] });
          } else if (ev === 'done') {
            api.getCart().then(onCartUpdate).catch(() => {});
            const orderId = data.toolCalls?.find(t => t.tool === 'place_order')?.output?.order_id;
            if (data.orderPlaced && orderId) setActiveOrders(prev => [...prev, orderId]);
            finalize({ text: data.reply || '(empty reply)', steps: data.toolCalls?.length ? data.toolCalls : liveSteps });
          } else if (ev === 'error') {
            const msg = /rate/i.test(data?.error || '') ? '⏳ Rate limit — thoda ruk kar phir bhejo.'
              : /GEMINI_API_KEY/i.test(data?.error || '') ? '🔑 GEMINI_API_KEY missing in backend/.env'
              : `❌ ${data?.error || 'Agent error'}`;
            finalize({ text: msg, steps: liveSteps });
          }
        }
      }
      setMessages(prev => prev.map(m => m.id === typingId && m.typing ? { ...m, typing: false, text: m.text || '(no reply)', status: null } : m));    } catch (err) {
      const msg = err?.status === 429 ? '⏳ Rate limit — thoda ruk kar phir bhejo.'
        : err?.status === 503 ? '🔑 GEMINI_API_KEY missing in backend/.env'
        : `❌ ${err?.message || 'Agent error'}`;
      finalize({ text: msg, steps: [] });
    } finally {
      setLoading(false);
    }
  }, [loading, onCartUpdate]);

  function handleKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); }
  }

  return (
    <div className="chat-container">
      {activeOrders.map(id => (
        <OrderBanner key={id} orderId={id} onDone={() => setActiveOrders(p => p.filter(x => x !== id))} />
      ))}

      <div className="chat-messages">
        {messages.map(m => (
          <div key={m.id} className={`message message-${m.role}`}>
            {m.role === 'assistant' && <div className="message-avatar">🧞</div>}
            <div className="message-content">
              {m.typing
                ? <div className="message-text">
                    <div className="typing-indicator"><span/><span/><span/></div>
                    {m.status && <div className="chat-status">🔎 {m.status}</div>}
                  </div>
                : <div className="message-text"><MD text={m.text} /></div>}
              {m.steps?.length > 0 && (
                <div className="tool-calls">
                  <div className="tool-calls-label">🔧 {m.steps.length} tool call{m.steps.length > 1 ? 's' : ''}</div>
                  {m.steps.map((s, i) => (
                    <ToolCallBlock key={i} tool={s.tool} input={s.input} output={s.output} />
                  ))}
                </div>
              )}
            </div>
            {m.role === 'user' && (
              <div className="message-avatar user-avatar">{user?.name?.[0]?.toUpperCase() || '👤'}</div>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {!userSent && (
        <div className="suggestions-area">
          <div className="suggestions-label">Quick orders</div>
          <div className="suggestions">
            {QUICK.map((s, i) => (
              <button key={i} className="suggestion-chip" onClick={() => send(s.text)}>
                {s.icon} {s.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="chat-input-area">
        <div className="chat-input-wrapper">
          <textarea
            ref={inputRef}
            className="chat-input"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={handleKey}
            placeholder="Tell Genie what you'd like to eat…"
            rows={1}
            disabled={loading}
          />
          <button className="send-btn" onClick={() => send(input)} disabled={!input.trim() || loading}>
            {loading ? '⏳' : '➤'}
          </button>
        </div>
        <div className="chat-hint">Enter to send · Shift+Enter newline</div>
      </div>
    </div>
  );
}
