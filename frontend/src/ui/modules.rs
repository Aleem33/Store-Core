mod forms;
mod checkout;
mod records;
use super::*;
pub(crate) use forms::{dialog_content, form, purchase_item_fields};
pub(crate) use checkout::{cart_button_label, cart_line_amount, cart_summary, cart_total};

pub(crate) fn view(state: &State) -> String {
    match state.page_name() {
        "overview" => overview(state),
        "pos" => checkout::checkout(state),
        "receive" => receiving(state),
        "inventory" => records::inventory(state),
        "batches" => records::batches(state),
        "sales" | "sale-returns" | "purchases" | "purchase-returns" => records::history(state),
        "document" => records::document(state),
        "finance" => records::finance(state),
        "platform" => records::stores(state),
        "staff" => records::staff(state),
        "payment" => forms::payment(state),
        "subscription" => records::subscription(state),
        "subscription-receipts" => payments::owner(state),
        "payment-receipts" => payments::platform(state),
        "customers" => extras::customers(state),
        "customer" => extras::customer(state),
        "cash-closings" => extras::closings(state),
        "quotations" => extras::quotations(state),
        "quotation" => extras::quotation(state),
        "reports" => extras::reports(state),
        "receipt-settings" => extras::receipt_settings(state),
        _ => account(state),
    }
}

fn catalog(state: &State, is_pos: bool) -> String {
    let rows = rows(&state.data);
    let mut cards = String::new();
    for row in rows {
        let quantity = n(row, "stock");
        let name = val(row, "name");
        let category = val(row, "category");
        let accent = s(row, "name").chars().flat_map(char::to_uppercase).next().unwrap_or('•');
        let item_id = val(row, "id");
        let price = if is_pos && state.selected() == "quote" { money(n(row, "price_cents")) }
            else if is_pos { "Priced by batch".into() }
            else { format!("{} in stock", quantity) };
        let caption = if is_pos { if quantity > 0 { format!("{} in stock", quantity) } else { "Out of stock".into() } } else { val(row, "sku") };
        let action = if is_pos { "add-sale" } else { "purchase-item" };
        cards += &format!(r#"<button type="button" class="catalog-card" data-act="{}" data-value="{}"{}><span class="catalog-letter" aria-hidden="true">{}</span><span class="catalog-info"><small data-literal>{}</small><strong data-literal>{}</strong><span>{}</span></span><span class="catalog-price"><strong>{}</strong><span class="add-mark" aria-hidden="true">+</span></span></button>"#,
            action, item_id, disabled(is_pos && state.selected() != "quote" && quantity <= 0), esc(&accent.to_string()), category, name, caption, price);
    }
    let body = if cards.is_empty() {
        empty(if state.query.is_empty() { "No products yet" } else { "No matching products" },
            if state.query.is_empty() { "Add products to your inventory to start." } else { "Try a product name, SKU or barcode." })
    } else { format!(r#"<div class="catalog-grid">{}</div>"#, cards) };
    let hint = if is_pos { "Scan a barcode or press Enter after typing it." } else { "" };
    block(if is_pos { "Product catalog" } else { "Find products" }, hint,
        &(search(state, "Name, SKU or barcode", is_pos) + &body + &pager(state)))
}
fn invoice_review(state: &State) -> String {
    if state.scan_invoice.is_null() { return String::new(); }
    let mut detected = String::new();
    for (index, row) in rows(&state.scan_invoice).iter().enumerate() {
        let key = index.to_string();
        let details = [("Qty", s(row, "quantity")), ("Unit cost PKR", s(row, "unit_cost")), ("Detected amount PKR", s(row, "line_amount"))]
            .into_iter().filter(|(_, value)| !value.is_empty())
            .map(|(label, value)| format!("{} {}", label, esc(value))).collect::<Vec<_>>().join(" · ");
        detected += &format!(r#"<div class="item-row"><div><strong data-literal>{}</strong><small>{}</small></div><div class="row-actions">{}{}</div></div>"#,
            val(row, "name"), details, button("Review item", "review-invoice-item", &key, "btn small primary"),
            button("Skip item", "skip-invoice-item", &key, "btn small"));
    }
    if detected.is_empty() { detected += "<p>Use Find products to add any items the scan missed.</p>"; }
    if state.scan_invoice["truncated"] == true { detected += "<p>Only the first 100 detected rows are shown. Check the receipt for additional items.</p>"; }
    let unread_pages = items(&state.scan_invoice["unread_pages"]).iter().filter_map(Value::as_u64)
        .map(|page| page.to_string()).collect::<Vec<_>>().join(", ");
    if !unread_pages.is_empty() {
        detected += &format!("<p>Check PDF pages {} for items the scan may have missed.</p>", unread_pages);
    }
    let detected_total = s(&state.scan_invoice, "total");
    if let Some(total) = discounts::minor_units(detected_total).filter(|_| !detected_total.is_empty()) {
        let draft_total = state.purchase.iter().filter_map(|line| {
            let quantity = s(&line.fields, "quantity").parse::<i64>().ok()?;
            let cost = discounts::minor_units(s(&line.fields, "unit_cost"))?;
            quantity.checked_mul(cost)
        }).fold(0i64, i64::saturating_add);
        detected += &format!(r#"<p class="notice" role="status">Detected receipt total <strong>{}</strong> · Purchase items <strong>{}</strong>{}</p>"#,
            money(total), money(draft_total), if draft_total != total { ". Check the difference before saving." } else { "." });
    }
    detected += &format!(r#"<details class="invoice-text"><summary>Show detected text</summary><pre>{}</pre></details>{}"#,
        val(&state.scan_invoice, "text"), button("Clear scan", "clear-invoice-scan", "", "btn small"));
    block("Review scanned invoice", "Match each detected item to your catalog, then check the quantity, cost and batch details.", &detected)
}

fn receiving(state: &State) -> String {
    let mut positions = String::new();
    for (index, line) in state.purchase.iter().enumerate() {
        positions += &format!(r#"<div class="item-row"><div><strong data-literal>{}</strong><small>{} units · Batch {} · Cost PKR {} · Sale PKR {} each</small></div><div class="row-actions">{}{}</div></div>"#,
            val(&line.product, "name"), val(&line.fields, "quantity"), val(&line.fields, "lot"), val(&line.fields, "unit_cost"), val(&line.fields, "sale_price"),
            button("Edit", "edit-receive-item", &index.to_string(), "btn small"), button("Remove", "remove-receive", &index.to_string(), "btn small"));
    }
    if positions.is_empty() { positions = empty("No items added", "Choose products and enter their batch details."); }
    let remaining = !rows(&state.scan_invoice).is_empty();
    let form = format!(r#"<form class="stack checkout" data-form="purchase">{}<div class="form-grid">{}{}</div>{}{}<button type="submit" class="btn primary"{}>{}</button></form>"#,
        field("Supplier", "supplier", "text", &state.supplier, r#"required maxlength="150" placeholder="Supplier name""#),
        field("Supplier invoice number", "invoice_number", "text", &state.invoice_number, r#"maxlength="100""#),
        field("Supplier invoice date", "invoice_date", "date", &state.invoice_date, ""),
        select("Payment", "purchase_account", &account_options(&state.accounts, &state.purchase_account, "On credit"), false),
        if remaining { "<small>Review or skip the remaining scanned items before saving.</small>" } else { "" },
        disabled(state.purchase.is_empty() || state.busy || remaining), if state.busy { "Recording…" } else { "Save purchase" });
    invoice_review(state) + &format!(r#"<div class="split">{}<div>{}</div></div>"#, catalog(state, false), block("Purchase items", "", &(positions + &form)))
}
fn account(state: &State) -> String {
    let signout = format!(r#"<div class="item-row"><div data-literal><strong>{}</strong><small>{}</small></div>{}</div>"#,
        val(&state.user, "name"), val(&state.user, "email"), button("Sign out", "logout", "", "btn"));
    let password = form("password", "", &password_fields(), "Save password");
    let profile = if state.available("receipt-settings") { signout + &route_button("Receipt settings", "receipt-settings", "btn") } else { signout };
    let profile = block("Your profile", "", &profile);
    if state.user["demo_store"] == true { profile } else { profile + &block("Change password", "", &password) }
}
