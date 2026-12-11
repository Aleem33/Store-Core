use super::*;

fn row_list(lines: String) -> String { format!(r#"<div class="rows">{}</div>"#, lines) }
fn headings(value: &Value, title: &str, subtitle: &str, end: &str) -> String {
    format!(r#"<div class="item-row"><div><strong data-literal>{}</strong><small>{}</small></div><div class="row-actions">{}</div></div>"#,
        val(value, title), subtitle, end)
}
pub(super) fn inventory(state: &State) -> String {
    let mut lines = String::new();
    for row in rows(&state.data) {
        let id = s(row, "id");
        let stock = n(row, "stock");
        let tag = if n(row, "enabled") == 0 { badge("Inactive", "neutral") }
            else { badge(&format!("{} in stock", stock), if stock <= n(row, "reorder_level") { "warn" } else { "good" }) };
        let actions = tag + &route_button("Batches", &format!("batches/{}", id), "btn small") + &button("Edit", "edit-product", id, "btn small");
        let details = [val(row, "category"), val(row, "sku"), val(row, "barcode"), money(n(row, "price_cents"))]
            .into_iter().filter(|item| !item.is_empty()).collect::<Vec<_>>().join(" · ");
        lines += &headings(row, "name", &details, &actions);
    }
    if lines.is_empty() { lines = empty("No products found", "Add a product or change your search."); }
    block("Products", "", &(search(state, "Name, SKU or barcode", false) + &row_list(lines) + &pager(state)))
}
pub(super) fn batches(state: &State) -> String {
    let mut lines = String::new();
    for row in rows(&state.data) {
        let id = s(row, "id");
        let expiry = s(row, "expiry");
        let tag = if !expiry.is_empty() && expiry < s(&state.user, "today") { badge("Expired", "warn") } else { String::new() };
        let actions = tag + &badge(&format!("{} units", n(row, "available")), "neutral") + &button("Activity", "batch-events", id, "btn small") + &button("Edit", "edit-batch", id, "btn small");
        let details = format!("Lot {} · Expiry {} · Cost {} · Sale {} per unit", val(row, "lot"), iso_date(expiry), money(n(row, "cost_cents")), money(n(row, "sale_cents")));
        lines += &headings(row, "product_name", &details, &actions);
    }
    if lines.is_empty() { lines = empty("No batches found", "Recording a purchase creates its stock batches."); }
    block("Stock batches", "", &(search(state, "Product or lot number", false) + &row_list(lines) + &pager(state)))
}
pub(super) fn history(state: &State) -> String {
    let mut lines = String::new();
    for row in rows(&state.data) {
        let path = format!("document/{}", s(row, "id"));
        let paid = n(row, "outstanding_cents");
        let mut end = format!(r#"<strong class="money">{}</strong>"#, money(n(row, "total_cents")));
        if paid > 0 { end += &badge(&format!("{} due", money(paid)), "warn"); }
        end += &route_button("Open", &path, "btn small");
        end += &extras::print_menu("document", s(row, "id"), "", false);
        let mut details = format!("{} · {}", val(row, "contact"), iso_date(s(row, "created_at")));
        if !s(row, "invoice_number").is_empty() { details += &format!(" · Supplier invoice {}", val(row, "invoice_number")); }
        lines += &headings(row, "reference", &details, &end);
    }
    if lines.is_empty() { lines = empty("No matching records", "Completed transactions appear here."); }
    block("Transactions", "", &(search(state, "Reference, customer or supplier", false) + &row_list(lines) + &pager(state)))
}
pub(super) fn document(state: &State) -> String {
    let record = &state.data;
    let kind = s(record, "kind");
    let allowed_return = match kind { "sale" => state.allows("sales"), "purchase" => state.allows("purchases"), _ => false };
    let outstanding = n(record, "outstanding_cents");
    let mut actions = extras::print_menu("document", s(record, "id"), "", true);
    if allowed_return && rows(record).iter().any(|item| n(item, "remaining") > 0) {
        actions += &button("Start return", "return", "", "btn");
    }
    if kind == "purchase" && outstanding > 0 && state.allows("purchases") {
        actions += &button("Make payment", "pay", "", "btn primary");
    }
    if !s(record, "source_id").is_empty() {
        actions += &route_button("Original document", &format!("document/{}", s(record, "source_id")), "btn");
    }
    let mut entries = String::new();
    for item in rows(record) {
        let mut description = format!("{} × {} · Batch {}", n(item, "quantity"), money(n(item, "unit_cents")), val(item, "lot"));
        let discount = n(item, "discount_cents");
        if discount > 0 { description += &format!(" · {} off", money(discount)); }
        let count = n(item, "returned");
        let end = if count > 0 { badge(&format!("{} returned", count), "warn") } else { String::new() };
        entries += &headings(item, "product_name", &description, &end);
    }
    let title = match kind { "sale" => "Sale receipt", "purchase" => "Purchase bill", "sale_return" => "Sale return", _ => "Purchase return" };
    let amounts = extras::totals(record);
    let invoice = [("Supplier invoice", val(record, "invoice_number")), ("Invoice date", if s(record, "invoice_date").is_empty() { String::new() } else { iso_date(s(record, "invoice_date")) })]
        .into_iter().filter(|(_, value)| !value.is_empty()).map(|(label, value)| format!("<small>{} {}</small>", label, value)).collect::<String>();
    let payments = items(&record["payments"]).iter().map(|item|
        headings(item, "account_name", &iso_date(s(item, "created_at")), &(badge(&money(-n(item, "amount_cents")), "neutral") + &extras::print_menu("ledger", s(item, "id"), "", false)))).collect::<String>();
    block(title, "", &format!(r#"<div class="document-meta"><div><strong>{}</strong><small>{} · {}</small>{}</div><div class="row-actions print-hide">{}</div></div>{}{}"#,
        val(record, "reference"), val(record, "contact"), iso_date(s(record, "created_at")), invoice, actions, row_list(entries), amounts))
        + &if payments.is_empty() { String::new() } else { block("Supplier payments", "", &payments) }
}
fn entry_label(kind: &str) -> &str {
    match kind {
        "sale" => "Sale", "sale_return" => "Sale refund", "purchase" => "Purchase", "purchase_return" => "Purchase refund",
        "supplier_payment" => "Supplier payment", "customer_payment" => "Customer debt payment", "opening" => "Opening balance", "income" => "Income", "expense" => "Expense", _ => "Transfer",
    }
}
pub(super) fn finance(state: &State) -> String {
    let mut list = String::new();
    for account in items(&state.accounts) {
        let kind = if s(account, "kind") == "bank" { "Bank account" } else { "Cash account" };
        list += &format!(r#"<article class="stat"><div><span class="stat-icon" aria-hidden="true">◈</span><span>{}</span></div><strong>{}</strong><small>{}</small></article>"#,
            kind, money(n(account, "balance_cents")), val(account, "name"));
    }
    let mut ledger = String::new();
    for entry in rows(&state.data) {
        let amount = n(entry, "amount_cents");
        let details = format!(r#"<span data-literal>{}</span> · <span>{}</span> · {}"#, val(entry, "account_name"), entry_label(s(entry, "kind")), iso_date(s(entry, "created_at")));
        let end = format!(r#"<strong class="{} money">{}</strong>"#, if amount < 0 { "negative-text" } else { "positive-text" }, money(amount));
        ledger += &headings(entry, "note", &details, &(end + &extras::print_menu("ledger", s(entry, "id"), "", false)));
    }
    if ledger.is_empty() { ledger = empty("No finance entries yet", "Sales, purchases, transfers and manual entries appear here."); }
    format!(r#"{}{}"#,
        block("Accounts", "", &(format!(r#"<div class="small-actions">{}{}</div><div class="stat-grid">{}</div>"#, button("Add account", "new-account", "", "btn"), route_button("Cash closing", "cash-closings", "btn"), list))),
        block("Account activity", "", &(row_list(ledger) + &pager(state))))
}
pub(super) fn staff(state: &State) -> String {
    let mut lines = String::new();
    for row in rows(&state.data) {
        let id = s(row, "id");
        let tags = items(&row["permissions"]).iter().filter_map(Value::as_str).map(|p| badge(label_for(p), "neutral")).collect::<String>();
        let status = if n(row, "enabled") == 1 { badge("Active", "good") } else { badge("Disabled", "neutral") };
        let end = status + &button("Edit access", "edit-staff", id, "btn small") + &button("Reset password", "reset-staff", id, "btn small");
        lines += &format!(r#"<div class="staff-row">{}<div class="tag-row">{}</div></div>"#, headings(row, "name", &val(row, "email"), &end), tags);
    }
    if lines.is_empty() { lines = empty("No staff accounts", "Add a staff member and choose which modules they can use."); }
    block("Staff members", "", &(row_list(lines) + &pager(state)))
}
pub(super) fn stores(state: &State) -> String {
    let mut lines = String::new();
    for row in rows(&state.data) {
        let id = s(row, "id");
        let active = s(row, "status") == "active";
        let status = if !active { badge("Suspended", "warn") } else if s(row, "expiry") < s(&state.user, "today") { badge("Expired", "warn") } else { badge("Active", "good") };
        let end = status + &button("Edit subscription", "edit-store", id, "btn small") + &button("Reset owner password", "reset-owner", id, "btn small") + &button("Delete store", "delete-store", id, "btn small danger-outline");
        let details = format!("{} · {} · Expires {} · {} due", val(row, "owner_name"), val(row, "owner_email"),
            iso_date(s(row, "expiry")), money(n(row, "due_cents")));
        lines += &headings(row, "name", &details, &end);
    }
    if lines.is_empty() { lines = empty("No stores registered", "Register a store to create its owner account and subscription."); }
    block("Registered stores", "", &format!(r#"<div class="small-actions">{}{}</div>{}{}"#,
        button("Open Demo Super Mart", "open-demo-mart", "", "btn primary"), route_button("Review payment receipts", "payment-receipts", "btn"), row_list(lines), pager(state)))
}
pub(super) fn subscription(state: &State) -> String {
    let row = &state.data;
    let expiry = iso_date(s(row, "expiry"));
    let due = money(n(row, "due_cents"));
    let status = if s(row, "status") == "suspended" { "Suspended" } else if state.locked() { "Expired" } else { "Active" };
    let mut bank = String::new();
    for (title, key) in [("Bank", "bank"), ("Account holder", "holder"), ("Account number or IBAN", "account"), ("Instructions", "instructions")] {
        if !s(row, key).is_empty() {
            bank += &format!(r#"<div><dt>{}</dt><dd>{}</dd></div>"#, title, val(row, key));
        }
    }
    let image = qr(row);
    let details = if bank.is_empty() && image.is_empty() { empty("Payment details unavailable", "Contact the administrator for renewal instructions.") }
        else { format!(r#"<dl class="detail-list">{}</dl>{}"#, bank, image) };
    block("Plan details", "", &format!(r#"<dl class="detail-list"><div><dt>Status</dt><dd>{}</dd></div><div><dt>Expiry date</dt><dd>{}</dd></div><div><dt>Amount due</dt><dd>{}</dd></div></dl>"#,
        status, expiry, due)) + &block("Bank payment", "", &(details + &route_button("Upload or view payment receipts", "subscription-receipts", "btn primary")))
}
pub(super) fn qr(row: &Value) -> String {
    if n(row, "has_qr") == 1 || row["has_qr"] == true {
        r#"<img class="payment-qr" src="/api/payment-qr" width="220" height="220" alt="Bank payment QR code">"#.into()
    } else { String::new() }
}
