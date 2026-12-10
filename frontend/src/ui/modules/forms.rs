use super::*;

pub(crate) fn form(action: &str, value: &str, fields: &str, label: &str) -> String {
    format!(r#"<form class="stack modal-form" data-form="{}" data-value="{}">{}<div class="form-actions">{}</div></form>"#,
        action, esc(value), fields, action_label(label, false))
}
fn text(label: &str, key: &str, value: &str, max: i64) -> String {
    field(label, key, "text", value, &format!("required maxlength=\"{}\"", max))
}
fn currency(label: &str, key: &str, value: &str, required: bool) -> String {
    field(label, key, "number", value, if required { r#"inputmode="decimal" step="0.01" min="0" max="999999999.99" required"# }
        else { r#"inputmode="decimal" step="0.01" min="0" max="999999999.99""# })
}
fn email(row: &Value, key: &str) -> String {
    field("Email address", "email", "email", s(row, key), r#"required maxlength="254" autocomplete="off""#)
}
fn password() -> String {
    field("Temporary password", "password", "password", "", r#"required minlength="6" maxlength="128" autocomplete="new-password" placeholder="At least 6 characters""#)
}
fn check(label: &str, name: &str, active: bool) -> String {
    format!(r#"<label class="check"><input type="checkbox" name="{}" value="1"{}><span>{}</span></label>"#, name, checked(active), esc(label))
}
fn date_input(label: &str, name: &str, value: &str, required: bool) -> String {
    field(label, name, "date", value, if required { "required" } else { "" })
}
fn staff_fields(row: &Value) -> String {
    let creating = row.is_null();
    let mut fields = text("Full name", "name", s(row, "name"), 150) + &email(row, "email");
    if creating { fields += &password(); }
    let flags = [("pos", "Point of sale"), ("sales", "Sale history and returns"), ("purchases", "Purchases and purchase returns"),
        ("inventory", "Products and batches"), ("finance", "Accounts and finance")];
    let permissions = flags.into_iter().map(|(key, label)| {
        check(label, key, items(&row["permissions"]).iter().any(|item| item.as_str() == Some(key)))
    }).collect::<String>();
    fields += &format!(r#"<fieldset><legend>Permissions</legend><div class="checks">{}</div></fieldset>"#, permissions);
    if !creating { fields += &check("Account enabled", "enabled", n(row, "enabled") == 1); }
    fields
}
fn store_fields(row: &Value) -> String {
    let creating = row.is_null();
    let mut fields = text("Store name", "name", s(row, "name"), 150);
    if creating { fields += &(text("Owner name", "owner_name", "", 150) + &email(row, "owner_email") + &password()); }
    fields += &format!(r#"<div class="form-grid">{}{}</div>"#,
        date_input("Expiry date", "expiry", s(row, "expiry"), true),
        currency("Amount due (PKR)", "due", &amount(n(row, "due_cents")), true));
    if !creating {
        let status = s(row, "status");
        fields += &select("Subscription status", "status", &(option("active", "Active", status) + &option("suspended", "Suspended", status)), true);
    }
    fields
}
fn product_fields(row: &Value) -> String {
    let title = text("Product name", "name", s(row, "name"), 150);
    let codes = field("Barcode", "barcode", "text", s(row, "barcode"), r#"id="product-barcode" maxlength="100" autocomplete="off""#);
    let scan = button("Scan", "scan-field", "product-barcode", "btn");
    let price = if row.is_null() { String::new() } else { amount(n(row, "price_cents")) };
    format!(r#"{}<div class="scan-field">{}{}</div><div class="form-grid">{}{}</div><div class="form-grid">{}{}</div>{}"#,
        title, codes, scan, field("SKU", "sku", "text", s(row, "sku"), r#"maxlength="100""#),
        field("Category", "category", "text", s(row, "category"), r#"maxlength="100""#),
        currency("Default sale price (PKR)", "price", &price, true),
        field("Reorder threshold", "reorder_level", "number", &n(row, "reorder_level").to_string(), r#"required min="0" max="1000000" step="1" inputmode="numeric""#),
        if row.is_null() { String::new() } else { check("Product available for sale", "enabled", n(row, "enabled") == 1) })
}
fn batch_fields(row: &Value) -> String {
    text("Batch or lot number", "lot", s(row, "lot"), 100)
        + &date_input("Expiry date", "expiry", s(row, "expiry"), false)
        + &format!("<p>Purchase cost per unit <strong>{}</strong></p>", money(n(row, "cost_cents")))
        + &currency("Batch sale price (PKR)", "sale_price", &amount(n(row, "sale_cents")), true)
        + &field("Stock adjustment (+ or − units)", "delta", "number", "0", r#"step="1" min="-1000000" max="1000000""#)
        + &field("Reason (required for adjustments)", "reason", "text", "", r#"maxlength="200""#)
}
pub(crate) fn purchase_item_fields(row: &Value) -> String {
    format!(r#"<div class="form-grid">{}{}{}</div>{}{}"#,
        field("Quantity", "quantity", "number", s(row, "quantity"), r#"required min="1" max="1000000" step="1" inputmode="numeric""#),
        currency("Unit cost (PKR)", "unit_cost", s(row, "unit_cost"), true), currency("Batch sale price (PKR)", "sale_price", s(row, "sale_price"), true), text("Batch or lot number", "lot", s(row, "lot"), 100),
        date_input("Expiry date (optional)", "expiry", s(row, "expiry"), false))
}
fn ledger_fields(accounts: &Value) -> String {
    let choices = account_options(accounts, "", "Choose an account");
    let kinds = option("income", "Income / deposit", "income") + &option("expense", "Expense / withdrawal", "income") + &option("transfer", "Transfer between accounts", "income");
    select("Entry type", "kind", &kinds, true) + &select("Account", "account_id", &choices, true)
        + &format!(r#"<div id="transfer-to" hidden>{}</div>"#, select("Destination account", "destination_id", &choices, false))
        + &currency("Amount (PKR)", "amount", "", true) + &text("Description", "note", "", 200)
}
fn return_fields(state: &State) -> String {
    let record = &state.data;
    let mut list = String::new();
    for item in rows(record) {
        let is_purchase = s(record, "kind") == "purchase";
        let mut count = n(item, "remaining");
        if is_purchase { count = count.min(n(item, "batch_available")); }
        if count < 1 { continue; }
        list += &field(&format!("{} · Batch {} (up to {})", s(item, "product_name"), s(item, "lot"), count),
            &format!("return_{}", s(item, "id")), "number", "0", &format!(r#"inputmode="numeric" min="0" max="{}" step="1""#, count));
    }
    if !items(&state.accounts).is_empty() {
        let hint = if s(record, "account_id").is_empty() { "Select if money is refunded" } else { "Use original account" };
        list += &select("Refund account", "account_id", &account_options(&state.accounts, "", hint), false);
    }
    list
}
pub(crate) fn dialog_content(state: &State, action: &str, id: &str) -> Option<(String, String)> {
    let item = rows(&state.data).iter().find(|item| s(item, "id") == id).unwrap_or(&Value::Null);
    let (title, fields, label) = match action {
        "new-product" => ("Add product", product_fields(&Value::Null), "Add product"),
        "new-customer" | "pos-customer" => ("Add customer", extras::customer_fields(&Value::Null), "Add customer"),
        "edit-customer" => ("Edit customer", extras::customer_fields(&state.data), "Save customer"),
        "collect-debt" => return Some(("Record debt payment".into(), extras::collect_form(state, id))),
        "edit-product" => ("Edit product", product_fields(item), "Save product"),
        "edit-batch" => ("Edit batch", batch_fields(item), "Save batch"),
        "new-staff" => ("Add staff member", staff_fields(&Value::Null), "Create account"),
        "edit-staff" => ("Edit staff access", staff_fields(item), "Save access"),
        "reset-staff" | "reset-owner" => ("Reset password", password(), "Reset password"),
        "new-store" => ("Register store", store_fields(&Value::Null), "Register store"),
        "edit-store" => ("Edit subscription", store_fields(item), "Save subscription"),
        "delete-store" if !item.is_null() => return Some(payments::delete_dialog(item)),
        "review-receipt" if !item.is_null() => return Some(payments::review_dialog(item)),
        "purchase-item" => ("Add purchase item", purchase_item_fields(&json!({"quantity": "1", "sale_price": amount(n(item, "price_cents"))})), "Add item"),
        "edit-receive-item" => {
            let line = state.purchase.get(id.parse::<usize>().ok()?)?;
            ("Edit purchase item", purchase_item_fields(&line.fields), "Save item")
        }
        "new-account" => ("Add account",
            text("Account name", "name", "", 150)
                + &select("Account type", "kind", &(option("bank", "Bank account", "bank") + &option("cash", "Cash account", "bank")), true)
                + &currency("Opening balance (PKR)", "opening", "0.00", true),
            "Add account"),
        "ledger" => ("Record account entry", ledger_fields(&state.accounts), "Record entry"),
        "return" => ("Return items", return_fields(state), "Record return"),
        "pay" => ("Pay supplier", select("Payment account", "account_id", &account_options(&state.accounts, "", "Choose an account"), true)
            + &currency("Amount (PKR)", "amount", &amount(n(&state.data, "outstanding_cents")), true), "Record payment"),
        _ => return None,
    };
    Some((title.into(), form(action, id, &fields, label)))
}
pub(super) fn payment(state: &State) -> String {
    let row = &state.data;
    let fields = field("Bank name", "bank", "text", s(row, "bank"), r#"maxlength="150""#)
        + &field("Account holder", "holder", "text", s(row, "holder"), r#"maxlength="150""#)
        + &field("Account number or IBAN", "account", "text", s(row, "account"), r#"maxlength="100""#)
        + &format!(r#"<label class="field"><span>Payment instructions</span><textarea name="instructions" maxlength="500" rows="3">{}</textarea></label>"#, val(row, "instructions"))
        + &records::qr(row)
        + &field("Bank QR image (JPG, PNG, or WebP)", "qr", "file", "", r#"accept=".jpg,.jpeg,.png,.webp,image/png,image/jpeg,image/pjpeg,image/webp""#)
        + &if records::qr(row).is_empty() { String::new() } else { check("Remove the current QR code", "remove_qr", false) };
    block("Renewal payment details", "", &form("payment", "", &fields, "Save payment details"))
}
