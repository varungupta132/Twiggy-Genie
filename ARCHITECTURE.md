# Architecture

One Node process on one port serves the web app, REST API and MCP endpoint.

```mermaid
flowchart LR
  W[React web chat] -->|/api/genie/chat| G[Genie agent]
  G <--> L[Gemini]
  G -->|MCP client| M[/MCP server /mcp/]
  X[Claude, Cursor, Inspector] -->|bearer token| M
  M --> A[Commerce REST API + guardrails]
  W -->|cart, orders| A
  A --> D[(SQLite)]
```

## Data model
`users`, `restaurants`, `dishes`, `carts`, `cart_items`, `confirmation_tokens`, `orders`, `order_history`. Carts, confirmations and orders are scoped by `user_id`. A cart holds one restaurant plus the restrictions stated in chat.

## Order flow
1. `add_to_cart` checks closed restaurant, diet, allergens, budget and delivery-time limit.
2. `preview_order` re-checks and issues a confirmation id bound to a hash of the cart, with an expiry.
3. `place_order` accepts it once, only for the same user and unchanged cart. Totals above Rs 2000 also need `confirm_high_value`.
4. The agent has no `place_order` tool. Code calls it only after the user's explicit yes in a later message.
5. Status is derived from `placed_at`, so it survives restarts.

## Trade-offs
- SQLite is simple and enough for one server; it cannot scale to several instances.
- MCP tools call the REST API over loopback, so rules live in one place at the cost of one extra hop.
- Chat history is kept in memory and is lost on restart.
- Restaurant descriptions are never sent to the model.
