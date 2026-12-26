import React, { useState } from 'react';

// ── Human-readable summary for each tool call ─────────────────────────────────
function getSummary(tool, input, output) {
  try {
    switch (tool) {
      case 'search_restaurants': {
        const count = output?.total || output?.restaurants?.length || 0;
        const city  = input?.city || 'your city';
        const cui   = input?.cuisine ? ` (${input.cuisine})` : '';
        return `🔍 Searched restaurants in ${city}${cui} — ${count} found`;
      }
      case 'get_menu': {
        const count = output?.total || output?.dishes?.length || 0;
        const name  = output?.restaurant?.name || input?.restaurant_id || 'restaurant';
        return `📋 Got menu from ${name} — ${count} dishes`;
      }
      case 'add_to_cart': {
        if (output?.error) return `⛔ Not added: ${output.error}`;
        const name = output?.items?.slice(-1)[0]?.name || input?.dish_id || 'dish';
        const qty  = input?.quantity || 1;
        const tot  = output?.total_amount ? ` · cart ₹${output.total_amount}` : '';
        return `🛒 Added ${name} ×${qty}${tot}`;
      }
      case 'view_cart': {
        const count = output?.item_count || output?.items?.length || 0;
        const tot   = output?.total_amount ? ` · ₹${output.total_amount}` : '';
        return `👁️ Viewed cart — ${count} item(s)${tot}`;
      }
      case 'update_cart_item':
        return `✏️ Updated quantity to ×${input?.quantity}`;
      case 'remove_cart_item':
        return `🗑️ Removed ${output?.name || 'item'} from cart`;
      case 'clear_cart':
        return '🗑️ Cleared cart';
      case 'preview_order': {
        const tot = output?.total_amount ? `₹${output.total_amount}` : '';
        const r   = output?.restaurant?.name || '';
        return `📝 Order preview — ${r} · ${tot}${output?.budget_warning ? ' ⚠️ over ₹2000' : ''}`;
      }
      case 'place_order': {
        const id = output?.order_id?.slice(0,8) || '';
        return `🎉 Order placed! ID: ${id}… · ₹${output?.total_amount || ''}`;
      }
      case 'track_order':
        return `📦 Order ${input?.order_id?.slice(0,8)||''}… → ${output?.status || ''}`;
      case 'cancel_order':
        return `❌ Order cancelled`;
      case 'list_orders': {
        const c = Array.isArray(output) ? output.length : 0;
        return `📜 Fetched ${c} recent order(s)`;
      }
      default:
        return `⚙️ ${tool}`;
    }
  } catch {
    return `⚙️ ${tool}`;
  }
}

export default function ToolCallBlock({ tool, input, output }) {
  const [open, setOpen] = useState(false);
  const summary = getSummary(tool, input, output);
  const isError = output?.error || output?.isError;

  return (
    <div className={`tool-block ${isError ? 'tool-error' : ''}`}>
      <button className="tool-header" onClick={() => setOpen(o => !o)}>
        <span className="tool-summary">{summary}</span>
        <span className="tool-toggle">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="tool-body">
          {Object.keys(input || {}).length > 0 && (
            <div className="tool-section">
              <div className="tool-section-label">Input</div>
              <pre>{JSON.stringify(input, null, 2)}</pre>
            </div>
          )}
          <div className="tool-section">
            <div className="tool-section-label">Output</div>
            <pre>{JSON.stringify(output, null, 2)}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
