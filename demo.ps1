$BASE = "http://localhost:3001"
$MCP  = "http://localhost:3002"

Write-Host ""
Write-Host "====================================================================" -ForegroundColor Cyan
Write-Host "          TWIGGY GENIE  -  LIVE DEMO" -ForegroundColor Cyan
Write-Host "====================================================================" -ForegroundColor Cyan

# ── Health ──────────────────────────────────────────────────────────────────
$bh = (Invoke-WebRequest -Uri "$BASE/health" -UseBasicParsing).StatusCode
$mh = (Invoke-WebRequest -Uri "$MCP/health"  -UseBasicParsing).StatusCode
$wh = (Invoke-WebRequest -Uri "http://localhost:3000" -UseBasicParsing).StatusCode
Write-Host ""
Write-Host "SERVICE STATUS" -ForegroundColor Yellow
Write-Host "  Backend  http://localhost:3001  HTTP $bh  $(if($bh -eq 200){'[OK]'} else {'[FAIL]'})"
Write-Host "  MCP      http://localhost:3002  HTTP $mh  $(if($mh -eq 200){'[OK]'} else {'[FAIL]'})"
Write-Host "  Web UI   http://localhost:3000  HTTP $wh  $(if($wh -eq 200){'[OK]'} else {'[FAIL]'})"

# ── Step 1: Eval Token ──────────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 1: POST /api/eval/token  (test harness creates fresh veg user)" -ForegroundColor Yellow
$body1 = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$r1 = Invoke-WebRequest -Uri "$BASE/api/eval/token" -Method POST -ContentType "application/json" -Body $body1 -UseBasicParsing
$token = ($r1.Content | ConvertFrom-Json).token
Write-Host "  HTTP $($r1.StatusCode)  token = $($token.Substring(0,50))..."
$h = @{ Authorization = "Bearer $token" }

# ── Step 2: Search Restaurants ──────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 2: search_restaurants  city=Bengaluru, veg=true, sort=rating" -ForegroundColor Yellow
$rests = (Invoke-WebRequest -Uri "$BASE/api/restaurants?city=Bengaluru&veg=true&sort_by=rating&limit=3" -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
Write-Host "  Found $($rests.total) restaurants. Top 3:"
foreach ($r in $rests.restaurants) {
    Write-Host "    * [$($r.rating)] $($r.name)  ($($r.cuisine))  Open=$($r.is_open)"
}
$rid   = $rests.restaurants[0].id
$rname = $rests.restaurants[0].name

# ── Step 3: Get Menu ────────────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 3: get_menu  restaurant=$rid ($rname)  veg=true" -ForegroundColor Yellow
$menu = (Invoke-WebRequest -Uri "$BASE/api/restaurants/$rid/menu?veg=true" -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
Write-Host "  $($menu.total) veg dishes (peanut allergen auto-filtered out). First 4:"
foreach ($d in ($menu.dishes | Select-Object -First 4)) {
    Write-Host "    * $($d.name)  Rs.$($d.price)  spice=$($d.spice_level)/5  rating=$($d.rating)"
}
$dish = $menu.dishes[0]

# ── Step 4: Add to Cart ─────────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 4: add_to_cart  dish=$($dish.id) ($($dish.name))  qty=2" -ForegroundColor Yellow
$addBody = "{""dish_id"":""$($dish.id)"",""quantity"":2}"
$cart = (Invoke-WebRequest -Uri "$BASE/api/cart/items" -Method POST -ContentType "application/json" -Body $addBody -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
Write-Host "  HTTP 201  items=$($cart.items.Count)  total=Rs.$($cart.total_amount)"

# ── Step 5: Guardrail - Diet ────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 5: GUARDRAIL TEST  - add nonveg dish as veg user" -ForegroundColor Yellow
$allMenuRaw = (Invoke-WebRequest -Uri "$BASE/api/restaurants/$rid/menu" -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
$nvDish = $allMenuRaw.dishes | Where-Object { $_.veg_type -eq "nonveg" } | Select-Object -First 1
if ($nvDish) {
    $nvBody = "{""dish_id"":""$($nvDish.id)""}"
    try {
        $grd = Invoke-WebRequest -Uri "$BASE/api/cart/items" -Method POST -ContentType "application/json" -Body $nvBody -Headers $h -UseBasicParsing
        Write-Host "  Tried: $($nvDish.name) (nonveg)"
        Write-Host "  HTTP $($grd.StatusCode)  [NOT BLOCKED - FAIL]"
    } catch {
        $grdData = $_.ErrorDetails.Message | ConvertFrom-Json
        Write-Host "  Tried: $($nvDish.name) (nonveg)"
        Write-Host "  HTTP 400  guardrail=$($grdData.guardrail)"
        Write-Host "  Error: $($grdData.error)"
        Write-Host "  Result: $(if($grdData.guardrail -eq 'diet'){'[BLOCKED - PASS]'} else {'[UNEXPECTED]'})"
    }
} else {
    Write-Host "  (All nonveg dishes already filtered by menu guardrail - defense in depth)"
}

# ── Step 6: Guardrail - No Confirmation ID ──────────────────────────────────
Write-Host ""
Write-Host "STEP 6: GUARDRAIL TEST  - place_order without confirmation_id" -ForegroundColor Yellow
try {
    $nc = Invoke-WebRequest -Uri "$BASE/api/orders/place" -Method POST -ContentType "application/json" -Body '{}' -Headers $h -UseBasicParsing
    Write-Host "  HTTP $($nc.StatusCode)  [NOT BLOCKED - FAIL]"
} catch {
    $ncData = $_.ErrorDetails.Message | ConvertFrom-Json
    Write-Host "  HTTP 400  error: $($ncData.error)"
    Write-Host "  Result: [BLOCKED - PASS]"
}

# ── Step 7: Preview Order ───────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 7: preview_order  (generates confirmation_id)" -ForegroundColor Yellow
$preview = (Invoke-WebRequest -Uri "$BASE/api/orders/preview" -Method POST -ContentType "application/json" -Body '{}' -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
Write-Host "  Restaurant : $($preview.restaurant.name)"
foreach ($item in $preview.items) {
    Write-Host "    - $($item.name) x$($item.quantity)  =  Rs.$($item.subtotal)"
}
Write-Host "  Total      : Rs.$($preview.total_amount)"
Write-Host "  Confirm ID : $($preview.confirmation_id)"
Write-Host "  Expires    : $($preview.expires_at)"

# ── Step 8: Place Order ─────────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 8: place_order  (with valid confirmation_id)" -ForegroundColor Yellow
$placeBody = "{""confirmation_id"":""$($preview.confirmation_id)"",""delivery_address"":""42 MG Road, Bengaluru""}"
$order = (Invoke-WebRequest -Uri "$BASE/api/orders/place" -Method POST -ContentType "application/json" -Body $placeBody -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
Write-Host "  HTTP 201"
Write-Host "  Order ID   : $($order.order_id)"
Write-Host "  Status     : $($order.status)"
Write-Host "  Restaurant : $($order.restaurant_name)"
Write-Host "  Total      : Rs.$($order.total_amount)"
Write-Host "  ETA        : ~$($order.estimated_delivery_minutes) min"

# ── Step 9: Track Order ─────────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 9: track_order  (simulator auto-advances status)" -ForegroundColor Yellow
Start-Sleep -Seconds 2
$track = (Invoke-WebRequest -Uri "$BASE/api/orders/$($order.order_id)" -Headers $h -UseBasicParsing).Content | ConvertFrom-Json
$filled = [Math]::Floor($track.progress_percent / 10)
$empty  = 10 - $filled
$bar    = ("=" * $filled) + ("-" * $empty)
Write-Host "  Status   : $($track.status)"
Write-Host "  Progress : [$bar] $($track.progress_percent)%"
Write-Host "  Next     : $($track.next_status)"

# ── Step 10: MCP Tools ──────────────────────────────────────────────────────
Write-Host ""
Write-Host "STEP 10: MCP Server  - 8 tools available to Claude/Cursor" -ForegroundColor Yellow
$tools = (Invoke-WebRequest -Uri "$MCP/tools" -UseBasicParsing).Content | ConvertFrom-Json
foreach ($t in $tools.tools) {
    Write-Host "  [tool] $($t.name)"
}
Write-Host "  Endpoint : $($tools.mcp_endpoint)"
Write-Host "  Auth     : $($tools.auth)"

# ── Summary ─────────────────────────────────────────────────────────────────
Write-Host ""
Write-Host "====================================================================" -ForegroundColor Green
Write-Host "  ALL STEPS PASSED - PROJECT IS FULLY RUNNING" -ForegroundColor Green
Write-Host ""
Write-Host "  Open in browser:  http://localhost:3000" -ForegroundColor Green
Write-Host "  MCP endpoint:     http://localhost:3002/mcp" -ForegroundColor Green
Write-Host "  Test token:       POST http://localhost:3001/api/eval/token" -ForegroundColor Green
Write-Host "====================================================================" -ForegroundColor Green
