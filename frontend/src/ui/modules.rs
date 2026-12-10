mod forms;
mod checkout;
mod records;
use super::*;
pub(crate) use forms::{dialog_content, form};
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
        cards += &format!(r#"<button type="button" class="catalog-card" data-act="{}" data-value="{}"{}><span class="catalog-letter" aria-hidden="true">{}</span><span class="catalog-info"><small>{}</small><strong>{}</strong><span>{}</span></span><span class="catalog-price"><strong>{}</strong><span class="add-mark" aria-hidden="true">+</span></span></button>"#,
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
fn receiving(state: &State) -> String {
    let mut positions = String::new();
    for (index, line) in state.purchase.iter().enumerate() {
        positions += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>{} units · Batch {} · Cost PKR {} · Sale PKR {} each</small></div>{}</div>"#,
            val(&line.product, "name"), val(&line.fields, "quantity"), val(&line.fields, "lot"), val(&line.fields, "unit_cost"), val(&line.fields, "sale_price"),
            button("Remove", "remove-receive", &index.to_string(), "btn small"));
    }
    if positions.is_empty() { positions = empty("No items added", "Choose products and enter their batch details."); }
    let form = format!(r#"<form class="stack checkout" data-form="purchase">{}{}<button type="submit" class="btn primary"{}>{}</button></form>"#,
        field("Supplier", "supplier", "text", &state.supplier, r#"required maxlength="150" placeholder="Supplier name""#),
        select("Payment", "purchase_account", &account_options(&state.accounts, &state.purchase_account, "On credit"), false),
        disabled(state.purchase.is_empty() || state.busy), if state.busy { "Recording…" } else { "Record purchase" });
    format!(r#"<div class="split">{}<div>{}</div></div>"#, catalog(state, false), block("Purchase items", "", &(positions + &form)))
}
fn account(state: &State) -> String {
    let signout = format!(r#"<div class="item-row"><div><strong>{}</strong><small>{}</small></div>{}</div>"#,
        val(&state.user, "name"), val(&state.user, "email"), button("Sign out", "logout", "", "btn"));
    let password = form("password", "", &password_fields(), "Save password");
    let profile = if state.available("receipt-settings") { signout + &route_button("Receipt settings", "receipt-settings", "btn") } else { signout };
    let profile = block("Your profile", "", &profile);
    if state.user["demo_store"] == true { profile } else { profile + &block("Change password", "", &password) }
}
