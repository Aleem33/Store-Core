use super::*;

pub(super) fn open() {
    if !state(|state| state.available("receive")) { return; }
    if state(|state| !state.scan_invoice.is_null()) {
        tell("Finish or clear this invoice scan before starting another.", true);
        go("receive");
        return;
    }
    show_dialog("Scan Purchase Invoice", r#"<div class="stack invoice-source">
      <p>Take a photo or upload a receipt image or PDF. The scan runs on this device.</p>
      <label class="invoice-file">Take photo<input type="file" name="invoice_image" aria-label="Take photo" accept="image/*" capture="environment" data-act="prepare-purchase-ocr"></label>
      <label class="invoice-file">Upload receipt<input type="file" name="invoice_image" aria-label="Upload receipt" accept="image/*" data-act="prepare-purchase-ocr"></label>
      <label class="invoice-file">Upload PDF<input type="file" name="invoice_image" aria-label="Upload PDF" aria-describedby="invoice-pdf-limit" accept="application/pdf,.pdf">
        <small id="invoice-pdf-limit">Up to 20 pages and 24 MB</small></label>
      <p id="invoice-scan-status" role="status" aria-live="polite"></p>
    </div>"#);
}

pub(super) fn read(input: HtmlInputElement) {
    let Some(status) = element("invoice-scan-status") else { return; };
    if !state(|state| state.available("receive")) { return; }
    if status.has_attribute("data-scanning") {
        input.set_value("");
        return;
    }
    let _ = status.set_attribute("data-scanning", "");
    status.set_text_content(Some("Opening invoice…"));
    let session_id = state(|state| s(&state.user, "id").to_owned());
    spawn_local(async move {
        let result = JsFuture::from(read_invoice(&input)).await.ok().and_then(|value| value.as_string())
            .and_then(|text| serde_json::from_str::<Value>(&text).ok()).unwrap_or_else(|| json!({"error": "The scanner could not start. Try again or enter the purchase manually."}));
        if !status.is_connected() || !dialog().is_some_and(|dialog| dialog.open())
            || !state(|state| s(&state.user, "id") == session_id) { return; }
        let _ = status.remove_attribute("data-scanning");
        input.set_value("");
        if let Some(message) = result["error"].as_str() {
            status.set_text_content(Some(message));
            return;
        }
        change(|state| {
            if state.supplier.is_empty() { state.supplier = s(&result, "supplier").to_owned(); }
            if state.invoice_number.is_empty() { state.invoice_number = s(&result, "invoice_number").to_owned(); }
            if state.invoice_date.is_empty() { state.invoice_date = s(&result, "invoice_date").to_owned(); }
            state.scan_invoice = result;
        });
        close_dialog();
        go("receive");
    });
}

pub(super) fn open_item(index: usize) {
    let Some(item) = state(|state| rows(&state.scan_invoice).get(index).cloned()) else { return; };
    let name = s(&item, "name");
    let initial = name.chars().take(100).collect::<String>();
    change(|state| {
        state.scan_item_index = index;
        state.scan_products = Value::Null;
    });
    let body = format!(r#"<div class="stack invoice-picker">
      <p>Match <strong>{}</strong> to a product in your catalog.</p>
      <label for="invoice-product-query">Search products</label>
      <input id="invoice-product-query" type="search" name="invoice_product_query" value="{}" maxlength="100" placeholder="Name, SKU or barcode">
      <div id="invoice-product-results" aria-live="polite"></div>
    </div>"#, esc(name), esc(&initial));
    show_dialog("Match purchase item", &body);
    lookup(initial);
}

pub(super) fn lookup(value: String) {
    let Some(output) = element("invoice-product-results") else { return; };
    let generation = change(|state| {
        state.scan_products = Value::Null;
        state.lookup_generation = state.lookup_generation.wrapping_add(1);
        state.lookup_generation
    });
    output.set_text_content(Some("Searching products…"));
    spawn_local(async move {
        let _ = JsFuture::from(wait_to_search()).await;
        let current = || output.is_connected() && dialog().is_some_and(|dialog| dialog.open())
            && state(|state| state.lookup_generation == generation);
        if !current() { return; }
        let result = api("GET", &format!("/api/products?q={}", query(value.trim())), Value::Null).await;
        if !current() { return; }
        match result {
            Ok(data) if rows(&data).is_empty() => output.set_text_content(Some("No matching products. Search by a shorter name, SKU or barcode.")),
            Ok(data) => {
                let mut results = String::new();
                for row in rows(&data) {
                    let label = if s(row, "sku").is_empty() { s(row, "name").into() }
                                else { format!("{} · {}", s(row, "name"), s(row, "sku")) };
                    results += &ui::button(&label, "choose-invoice-product", s(row, "id"), "btn");
                }
                if data["more"] == true { results += "<small>Refine the search to see more matches.</small>"; }
                change(|state| state.scan_products = data);
                render_markup(&output, &results);
            }
            Err(error) => output.set_text_content(Some(&error.message))
        }
    });
}

pub(super) fn choose_product(id: &str) {
    let Some((product, item)) = state(|state| Some((rows(&state.scan_products).iter().find(|row| s(row, "id") == id)?.clone(),
        rows(&state.scan_invoice).get(state.scan_item_index)?.clone()))) else { return; };
    let mut fields = item;
    fields["sale_price"] = json!(amount(n(&product, "price_cents")));
    let body = format!("<p>Detected <strong>{}</strong></p>{}", val(&fields, "name"), ui::form("confirm-invoice-item", id,
        &ui::purchase_item_fields(&fields), "Add item"));
    show_dialog(&format!("Review {}", s(&product, "name")), &body);
}

pub(super) fn take_item(state: &mut State, id: &str, mut fields: Value) -> Option<PurchaseItem> {
    let product = rows(&state.scan_products).iter().find(|row| s(row, "id") == id)?.clone();
    let lines = state.scan_invoice["items"].as_array_mut()?;
    if state.scan_item_index >= lines.len() { return None; }
    fields["product_id"] = json!(id);
    lines.remove(state.scan_item_index);
    state.scan_products = Value::Null;
    Some(PurchaseItem { product, fields })
}

pub(super) fn skip(index: usize) {
    change(|state| {
        if let Some(lines) = state.scan_invoice["items"].as_array_mut() {
            if index < lines.len() { lines.remove(index); }
        }
    });
    render();
}

pub(super) fn clear() {
    change(|state| {
        state.scan_invoice = Value::Null;
        state.scan_products = Value::Null;
    });
    render();
}
