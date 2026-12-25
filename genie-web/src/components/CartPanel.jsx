import React, { useState } from 'react';
import { api } from '../api/backend.js';

export default function CartPanel({ cart, onRefresh, onClose }) {
  const [loading, setLoading] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [orderPlaced, setOrderPlaced] = useState(null);

  async function handleRemoveItem(itemId) {
    await api.removeCartItem(itemId);
    onRefresh();
  }

  async function handlePreview() {
    setLoading(true);
    try {
      const preview = await api.previewOrder();
      setPreviewData(preview);
    } catch (e) {
      alert('Error: ' + e.message);
    } finally {
      setLoading(false);
    }
  }

  async function handlePlaceOrder() {
    if (!previewData) return;
    setLoading(true);
    try {
      const order = await api.placeOrder(previewData.confirmation_id);
      setOrderPlaced(order);
      setPreviewData(null);
      onRefresh();
    } catch (e) {
      alert('Error placing order: ' + e.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleClearCart() {
    if (!confirm('Clear your cart?')) return;
    await api.clearCart();
    setPreviewData(null);
    onRefresh();
  }

  return (
    <div className="cart-panel">
      <div className="cart-panel-header">
        <h3>🛒 Cart</h3>
        <button className="close-btn" onClick={onClose}>✕</button>
      </div>

      {orderPlaced ? (
        <div className="order-success">
          <div className="success-icon">🎉</div>
          <h4>Order Placed!</h4>
          <p>Order ID: <code>{orderPlaced.order_id}</code></p>
          <p>🏪 {orderPlaced.restaurant_name}</p>
          <p>💰 ₹{orderPlaced.total_amount}</p>
          <p>⏱️ ~{orderPlaced.estimated_delivery_minutes} min</p>
          <button onClick={() => { setOrderPlaced(null); onRefresh(); }}>Order More</button>
        </div>
      ) : !cart || cart.items?.length === 0 ? (
        <div className="cart-empty">
          <p>Your cart is empty</p>
          <p className="cart-hint">Ask Genie to add items!</p>
        </div>
      ) : (
        <>
          <div className="cart-restaurant">
            🏪 {cart.restaurant_name}
          </div>

          <div className="cart-items">
            {cart.items?.map(item => (
              <div key={item.cart_item_id} className="cart-item">
                <div className="cart-item-info">
                  <span className="cart-item-name">{item.name}</span>
                  <span className={`veg-dot ${item.veg_type}`}></span>
                </div>
                <div className="cart-item-controls">
                  <span className="cart-item-qty">×{item.quantity}</span>
                  <span className="cart-item-price">₹{item.subtotal}</span>
                  <button className="remove-btn" onClick={() => handleRemoveItem(item.cart_item_id)}>✕</button>
                </div>
              </div>
            ))}
          </div>

          <div className="cart-total">
            <span>Total</span>
            <span>₹{cart.total_amount}</span>
          </div>

          {previewData && (
            <div className="preview-box">
              <h4>📋 Order Preview</h4>
              {previewData.budget_warning && (
                <div className="budget-warning">⚠️ {previewData.budget_warning}</div>
              )}
              <p>Confirm ₹{previewData.total_amount} order from {previewData.restaurant?.name}?</p>
              <div className="preview-actions">
                <button className="confirm-btn" onClick={handlePlaceOrder} disabled={loading}>
                  {loading ? '...' : '✅ Place Order'}
                </button>
                <button className="cancel-btn" onClick={() => setPreviewData(null)}>Cancel</button>
              </div>
            </div>
          )}

          {!previewData && (
            <div className="cart-actions">
              <button className="checkout-btn" onClick={handlePreview} disabled={loading}>
                {loading ? '...' : '📋 Preview Order'}
              </button>
              <button className="clear-btn" onClick={handleClearCart}>🗑️ Clear</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
