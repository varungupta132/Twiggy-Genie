import React, { useState, useRef, useEffect, useCallback } from 'react';
import ToolCallBlock from './ToolCallBlock.jsx';
import { api } from '../api/backend.js';

// ── Markdown renderer ────────────────────────────────────────────────────────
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

// ── Order banner ─────────────────────────────────────────────────────────────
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
      } catch {}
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
      {(status === 'DELIVERED' || status === 'CANCELLED') && <span className="ob-done" onClick={onDone}>✕</span>}
    </div>
  );
}

// ── Default chips ─────────────────────────────────────────────────────────────
const DEFAULT_CHIPS = [
  { icon: '🌶️', label: 'Spicy veg under ₹300',   text: 'something spicy veg under 300' },
  { icon: '🍗', label: 'Chicken biryani',         text: 'chicken biryani'               },
  { icon: '🥗', label: 'Light Jain lunch',        text: 'light jain lunch'              },
  { icon: '🛒', label: 'View my cart',            text: 'show my cart'                  },
];

// ── Strip markdown/emoji for TTS ──────────────────────────────────────────────
function stripForSpeech(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[\u{1F300}-\u{1FFFF}]/gu, '')
    .replace(/[*_~#]/g, '')
    .replace(/\n+/g, '. ')
    .replace(/\.{2,}/g, '.')
    .trim();
}

// ── Voice mode states ─────────────────────────────────────────────────────────
// voiceMode: 'off' | 'listening' | 'thinking' | 'speaking'

export default function Chat({ user, onCartUpdate }) {
  const [messages, setMessages]         = useState([]);
  const [input, setInput]               = useState('');
  const [loading, setLoading]           = useState(false);
  const [activeOrders, setActiveOrders] = useState([]);
  const [chips, setChips]               = useState(DEFAULT_CHIPS);
  const [contextInfo, setContextInfo]   = useState(null);

  // Continuous voice mode
  const [voiceMode, setVoiceMode]       = useState('off'); // off | listening | thinking | speaking
  const [voiceEnabled, setVoiceEnabled] = useState(false); // is continuous mode ON
  const [hasStt, setHasStt]             = useState(false);
  const [hasTts, setHasTts]             = useState(false);
  const [interimText, setInterimText]   = useState('');

  const recognitionRef  = useRef(null);
  const voiceEnabledRef = useRef(false); // ref so callbacks see latest value
  const loadingRef      = useRef(false);
  const bottomRef       = useRef(null);
  const inputRef        = useRef(null);
  const userSent        = messages.some(m => m.role === 'user');

  useEffect(() => {
    setHasStt(!!(window.SpeechRecognition || window.webkitSpeechRecognition));
    setHasTts(!!window.speechSynthesis);
  }, []);

  // Keep refs in sync
  useEffect(() => { voiceEnabledRef.current = voiceEnabled; }, [voiceEnabled]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);

  // Welcome
  useEffect(() => {
    setMessages([{
      id: 'welcome', role: 'assistant',
      text: `Hey${user?.name ? ` **${user.name}**` : ''}! 🧞 I'm Genie, your food ordering assistant.${user?.diet ? ` I know you prefer **${user.diet}**` : ''}${user?.city ? ` and you're in **${user.city}**` : ''}.\n\nWhat would you like to eat today? 😋`,
      steps: []
    }]);
  }, [user]);

  // Weather context chips
  useEffect(() => {
    if (!user) return;
    api.getContext().then(ctx => {
      setContextInfo(ctx);
      if (ctx?.suggestions?.length) setChips(ctx.suggestions);
    }).catch(() => {});
  }, [user]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  // Voice starts in English and follows the language of the user's latest message.
  const langRef = useRef('en-IN');

  // ── Speak then auto-listen ────────────────────────────────────────────────
  const speakAndListen = useCallback((text) => {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    setVoiceMode('speaking');

    const utt = new SpeechSynthesisUtterance(stripForSpeech(text));
    utt.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : 'en-IN';
    utt.rate = 1.05;

    utt.onend = () => {
      // After Genie speaks, auto-restart listening if voice mode still on
      if (voiceEnabledRef.current) {
        startListening();
      } else {
        setVoiceMode('off');
      }
    };
    utt.onerror = () => {
      if (voiceEnabledRef.current) startListening();
      else setVoiceMode('off');
    };

    window.speechSynthesis.speak(utt);
  }, []);

  // ── Start listening ───────────────────────────────────────────────────────
  const startListening = useCallback(() => {
    if (!voiceEnabledRef.current) return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    // Don't start if already processing
    if (loadingRef.current) {
      setVoiceMode('thinking');
      return;
    }

    const rec = new SpeechRecognition();
    rec.lang = langRef.current;
    rec.interimResults = true;
    rec.continuous = false; // one utterance at a time for reliability
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      setVoiceMode('listening');
      setInterimText('');
    };

    rec.onresult = (e) => {
      const transcript = Array.from(e.results).map(r => r[0].transcript).join('');
      setInterimText(transcript);
      if (e.results[e.results.length - 1].isFinal && transcript.trim()) {
        setInterimText('');
        setInput(transcript);
        // Trigger send
        sendVoiceMessage(transcript);
      }
    };

    rec.onerror = (e) => {
      // 'no-speech' is normal — just restart
      if (e.error === 'no-speech' && voiceEnabledRef.current) {
        setTimeout(() => { if (voiceEnabledRef.current && !loadingRef.current) startListening(); }, 300);
      } else {
        setVoiceMode('listening');
        if (voiceEnabledRef.current) setTimeout(startListening, 1000);
      }
    };

    rec.onend = () => {
      // If we ended without a result and voice is still on, restart
      if (voiceEnabledRef.current && !loadingRef.current) {
        setTimeout(() => { if (voiceEnabledRef.current && !loadingRef.current) startListening(); }, 300);
      }
    };

    recognitionRef.current = rec;
    try { rec.start(); } catch {}
  }, []);

  // ── Toggle continuous voice mode ──────────────────────────────────────────
  const toggleVoice = useCallback(() => {
    if (voiceEnabled) {
      // Turn off
      voiceEnabledRef.current = false;
      setVoiceEnabled(false);
      setVoiceMode('off');
      setInterimText('');
      window.speechSynthesis?.cancel();
      try { recognitionRef.current?.stop(); } catch {}
    } else {
      // Turn on
      voiceEnabledRef.current = true;
      setVoiceEnabled(true);
      // Speak welcome and then start listening
      const welcome = "Go ahead, I'm listening.";
      speakAndListen(welcome);
    }
  }, [voiceEnabled, speakAndListen]);

  // ── Send message (shared by text + voice) ────────────────────────────────
  const send = useCallback(async (text) => {
    if (!text?.trim() || loading) return;
    setInput('');
    setInterimText('');
    setLoading(true);
    if (voiceEnabledRef.current) setVoiceMode('thinking');

    // Stop mic while processing
    try { recognitionRef.current?.stop(); } catch {}
    window.speechSynthesis?.cancel();

    langRef.current = /[\u0900-\u097F]|\b(hai|karo|kar do|mujhe|chahiye|kya|khana|andar|batao|mangao)\b/i.test(text) ? 'hi-IN' : 'en-IN';
    const typingId = `t-${Date.now()}`;
    const fired = { done: false };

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
      // Speak reply if voice mode on
      if (voiceEnabledRef.current && patch.text) {
        speakAndListen(patch.text);
      }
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
          else if (ev === 'tool' && data?.tool) { liveSteps.push(data); patchTyping({ steps: [...liveSteps] }); }
          else if (ev === 'done') {
            api.getCart().then(onCartUpdate).catch(() => {});
            const orderId = data.toolCalls?.find(t => t.tool === 'place_order')?.output?.order_id;
            if (data.orderPlaced && orderId) setActiveOrders(prev => [...prev, orderId]);
            finalize({ text: data.reply || '(empty reply)', steps: data.toolCalls?.length ? data.toolCalls : liveSteps });
          } else if (ev === 'error') {
            const errMsg = data?.error || '';
            const msg = /rate.?limit|429/i.test(errMsg)
              ? '⏳ Too many requests — please wait a moment and try again.'
              : /503|high demand|unavailable/i.test(errMsg)
              ? '⏳ Genie is a bit busy right now. Please try again in a few seconds!'
              : /GEMINI_API_KEY/i.test(errMsg)
              ? '🔑 GEMINI_API_KEY missing in backend/.env'
              : `❌ Something went wrong. Please try again.`;
            finalize({ text: msg, steps: liveSteps });
          }
        }
      }
      setMessages(prev => prev.map(m => m.id === typingId && m.typing
        ? { ...m, typing: false, text: m.text || '(no reply)', status: null } : m));
    } catch (err) {
      const msg = err?.status === 429 ? '⏳ Too many requests — please wait a moment.'
        : err?.status === 503 ? '⏳ Genie is busy right now. Try again in a few seconds!'
        : `❌ ${err?.message || 'Something went wrong. Please try again.'}`;
      finalize({ text: msg, steps: [] });
    } finally {
      setLoading(false);
      // If voice mode on and not speaking (speakAndListen handles restart), nothing to do
      // If voice off, just clear mode
      if (!voiceEnabledRef.current) setVoiceMode('off');
    }
  }, [loading, onCartUpdate, speakAndListen]);

  // Keep sendVoiceMessage ref fresh so startListening callback can call it
  const sendRef = useRef(send);
  useEffect(() => { sendRef.current = send; }, [send]);
  function sendVoiceMessage(t) { sendRef.current(t); }

  function handleKey(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input); }
  }

  // Voice mode label + colour
  const voiceLabel = voiceMode === 'listening' ? '🎤 Sun raha hoon…'
    : voiceMode === 'thinking'  ? '🧠 Soch raha hoon…'
    : voiceMode === 'speaking'  ? '🔊 Bol raha hoon…'
    : null;

  return (
    <div className="chat-container">
      {activeOrders.map(id => (
        <OrderBanner key={id} orderId={id} onDone={() => setActiveOrders(p => p.filter(x => x !== id))} />
      ))}

      {/* Weather/time banner */}
      {contextInfo?.conditionText && (
        <div className="context-banner">
          {contextInfo.condition === 'Rainy' || contextInfo.condition === 'Stormy' ? '🌧️'
           : contextInfo.condition === 'Clear' ? '☀️' : '🌤️'}&nbsp;
          {contextInfo.city} · {contextInfo.timeOfDay} · {contextInfo.conditionText}
        </div>
      )}

      {/* Continuous voice indicator */}
      {voiceEnabled && voiceLabel && (
        <div className={`voice-indicator voice-${voiceMode}`}>
          <span className="voice-pulse" />
          {voiceLabel}
          <button className="voice-stop-btn" onClick={toggleVoice}>✕ Stop voice</button>
        </div>
      )}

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
                  {m.steps.map((s, i) => <ToolCallBlock key={i} tool={s.tool} input={s.input} output={s.output} />)}
                </div>
              )}
            </div>
            {m.role === 'user' && (
              <div className="message-avatar user-avatar">{user?.name?.[0]?.toUpperCase() || '👤'}</div>
            )}
          </div>
        ))}
        {/* Show interim speech text as ghost bubble */}
        {interimText && (
          <div className="message message-user interim-bubble">
            <div className="message-content">
              <div className="message-text interim-text">🎤 {interimText}</div>
            </div>
            <div className="message-avatar user-avatar">{user?.name?.[0]?.toUpperCase() || '👤'}</div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {!userSent && (
        <div className="suggestions-area">
          <div className="suggestions-label">
            {contextInfo
              ? `${contextInfo.timeOfDay === 'morning' ? '🌅 Morning' : contextInfo.timeOfDay === 'lunch' ? '🍱 Lunch time' : contextInfo.timeOfDay === 'snack' ? '☕ Snack time' : contextInfo.timeOfDay === 'dinner' ? '🌙 Dinner time' : '🌙 Late night'} suggestions`
              : 'Quick orders'}
          </div>
          <div className="suggestions">
            {chips.map((s, i) => (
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
            placeholder={voiceEnabled ? '🎤 Bol do ya yahan type karo…' : 'Tell Genie what you\'d like to eat…'}
            rows={1}
            disabled={loading}
          />

          {/* Continuous voice toggle button */}
          {hasStt && hasTts && (
            <button
              className={`voice-toggle-btn ${voiceEnabled ? 'voice-on' : ''}`}
              onClick={toggleVoice}
              title={voiceEnabled ? 'Voice mode band karo' : 'Voice mode shuru karo — ek baar click, baatein karte raho!'}
            >
              {voiceEnabled
                ? voiceMode === 'listening' ? '🔴' : voiceMode === 'speaking' ? '🔊' : '⏳'
                : '🎙️'}
            </button>
          )}

          <button className="send-btn" onClick={() => send(input)} disabled={!input.trim() || loading}>
            {loading ? '⏳' : '➤'}
          </button>
        </div>
        <div className="chat-hint">
          {voiceEnabled
            ? '🎙️ Voice mode ON — bolte raho, Genie sun raha hai!'
            : `Enter to send · Shift+Enter newline${hasStt && hasTts ? ' · 🎙️ click mic for hands-free voice' : ''}`}
        </div>
      </div>
    </div>
  );
}
