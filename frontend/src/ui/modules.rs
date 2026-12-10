mod forms;
mod records;
use super::*;
pub(crate) use forms::{dialog_content, form};

pub(crate) fn view(state: &State) -> String {
    match state.page_name() {
        "overview" => overview(state),
        "pos" => pos(state),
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
        let price = if is_pos { money(n(row, "price_cents")) } else { format!("{} in stock", quantity) };
        let caption = if is_pos { if quantity > 0 { format!("{} in stock", quantity) } else { "Out of stock".into() } } else { val(row, "sku") };
        let action = if is_pos { "add-sale" } else { "purchase-item" };
        cards += &format!(r#"<button type="button" class="catalog-card" data-act="{}" data-value="{}"{}><span class="catalog-letter" aria-hidden="true">{}</span><span class="catalog-info"><small>{}</small><strong>{}</strong><span>{}</span></span><span class="catalog-price"><strong>{}</strong><span class="add-mark" aria-hidden="true">+</span></span></button>"#,
            action, item_id, disabled(is_pos && quantity <= 0), esc(&accent.to_string()), category, name, caption, price);
    }
    let body = if cards.is_empty() {
        empty(if state.query.is_empty() { "No products yet" } else { "No matching products" },
            if state.query.is_empty() { "Add products to your inventory to start." } else { "Try a product name, SKU or barcode." })
    } else { format!(r#"<div class="catalog-grid">{}</div>"#, cards) };
    let hint = if is_pos { "Type a barcode and press Search to add an exact match." } else { "" };
    block(if is_pos { "Product catalog" } else { "Find products" }, hint,
        &(search(state, "Name, SKU or barcode", is_pos) + &body + &pager(state)))
}
fn pos(state: &State) -> String {
    let shortcuts = ["sales", "sale-returns", "purchases", "purchase-returns", "inventory", "batches", "finance"].into_iter()
        .filter(|route| state.available(route)).map(|route| link(route, "")).collect::<String>();
    let shortcuts = if shortcuts.is_empty() { String::new() } else {
        format!(r#"<nav class="quick-nav" aria-label="Point of sale shortcuts">{}</nav>"#, shortcuts)
    };
    let mut positions = String::new();
    let mut total = 0;
    let mut count = 0;
    for item in &state.cart {
        let id = val(&item.product, "id");
        let quantity = item.quantity;
        let line = n(&item.product, "price_cents") * quantity;
        count += quantity;
        total += line;
        positions += &format!(r#"<div class="item-row cart-row"><div><strong>{}</strong><small>{} per unit</small></div><div class="cart-end"><strong>{}</strong><div class="stepper"><button type="button" data-act="minus-sale" data-value="{}" aria-label="Decrease quantity">−</button><span>{}</span><button type="button" data-act="plus-sale" data-value="{}" aria-label="Increase quantity">+</button></div></div></div>"#,
            val(&item.product, "name"), money(n(&item.product, "price_cents")), money(line), id, quantity, id);
    }
    if positions.is_empty() { positions = empty("Your cart is empty", "Select a product or scan its barcode."); }
    let last = if state.last_receipt.is_null() { String::new() } else {
        format!(r#"<div class="notice success">Sale {} completed. {}</div>"#, val(&state.last_receipt, "reference"),
            route_button("View receipt", &format!("document/{}", s(&state.last_receipt, "id")), "text-link"))
    };
    let form = format!(r#"<form class="stack checkout" data-form="checkout"><div class="total"><span>Total</span><strong>{}</strong></div>{}{}<button type="submit" class="btn primary"{}>{}</button></form>"#,
        money(total), field("Customer (optional)", "sale_contact", "text", &state.sale_contact, r#"maxlength="150" placeholder="Walk-in customer""#),
        select("Payment account", "sale_account", &account_options(&state.accounts, &state.sale_account, "Choose an account"), true),
        disabled(state.cart.is_empty() || state.busy), if state.busy { "Completing…" } else { "Complete sale" });
    let cart = block("Current sale", &format!("{} {}", count, if count == 1 { "unit" } else { "units" }), &(positions + &form));
    format!(r#"{0}{1}<div class="split">{2}<div id="cart" tabindex="-1">{3}</div></div>{4}"#, shortcuts, last, catalog(state, true), cart,
        if count == 0 { String::new() } else { button(&format!("View cart · {}", money(total)), "cart", "", "btn primary cart-float") })
}
fn receiving(state: &State) -> String {
    let mut positions = String::new();
    for (index, line) in state.purchase.iter().enumerate() {
        positions += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>{} units · Batch {} · PKR {} each</small></div>{}</div>"#,
            val(&line.product, "name"), val(&line.fields, "quantity"), val(&line.fields, "lot"), val(&line.fields, "unit_cost"),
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
    block("Your profile", "", &signout) + &block("Change password", "", &password)
}
