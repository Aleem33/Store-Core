use super::*;

pub(super) fn checkout(state: &State) -> String {
    let quote = state.selected() == "quote";
    let shortcuts = ["sales", "sale-returns", "purchases", "purchase-returns", "inventory", "batches", "finance", "customers", "quotations", "reports"].into_iter()
        .filter(|route| state.available(route)).map(|route| link(route, "")).collect::<String>();
    let shortcuts = format!(r#"<nav class="quick-nav" aria-label="Point of sale shortcuts">{}</nav>"#, shortcuts);
    let mut positions = String::new();
    let mut count = 0;
    for item in &state.cart {
        let id = val(&item.product, "id");
        let quantity = item.quantity;
        let unit = n(&item.product, "price_cents");
        let gross = unit * quantity;
        let discount = item.discount.cents_off(gross);
        let details = if discount.unwrap_or(0) > 0 { format!("{} each · {} off", money(unit), money(discount.unwrap_or(0))) }
            else { format!("{} each", money(unit)) };
        count += quantity;
        positions += &format!(r#"<div class="item-row cart-row"><div><strong>{}</strong><small>{}</small>{}</div><div class="cart-end"><strong>{}</strong><div class="stepper"><button type="button" data-act="minus-sale" data-value="{}" aria-label="Decrease quantity">−</button><span>{}</span><button type="button" data-act="plus-sale" data-value="{}" aria-label="Increase quantity">+</button></div></div></div>"#,
            val(&item.product, "name"), details, button("Product discount", "line-discount", &id, "btn small"),
            money(gross - discount.unwrap_or(0)), id, quantity, id);
    }
    if positions.is_empty() { positions = empty("Your cart is empty", "Select a product or scan its barcode."); }
    let priced = discounts::totals(&state.cart, &state.bill_discount);
    let summary = if let Some(total) = &priced {
        let subtotal = if total.line + total.bill > 0 {
            format!(r#"<div class="cart-discounts"><span>Subtotal <strong>{}</strong></span><span>Product discounts <strong>{}</strong></span><span>Bill discount <strong>{}</strong></span></div>"#,
                money(total.subtotal), money(total.line), money(total.bill))
        } else { String::new() };
        let outstanding = if !quote {
            let due = discounts::minor_units(&state.sale_paid).filter(|amount| !state.sale_paid.is_empty() && *amount < total.due).map(|amount| total.due - amount);
            format!(r#"<div id="credit-balance" class="total due"{}><span>Customer balance</span><strong id="credit-amount">{}</strong></div>"#,
                if due.is_none() { " hidden" } else { "" }, money(due.unwrap_or_default()))
        } else { String::new() };
        format!(r#"{}<div class="total"><span>Total</span><strong>{}</strong></div>{}"#, subtotal, money(total.due), outstanding)
    } else { r#"<p class="notice danger">Review the discount amounts and quantities.</p>"#.into() };
    let selected = !state.sale_customer.is_null();
    let customer = if selected {
        format!(r#"<div class="item-row"><div><strong>{}</strong><small>{}</small></div>{}{}</div>"#,
            val(&state.sale_customer, "name"), val(&state.sale_customer, "phone"),
            button("Change", "customer-lookup", "", "btn small"), button("Remove", "remove-customer", "", "btn small"))
    } else {
        field("Customer (optional)", "sale_contact", "text", &state.sale_contact, r#"maxlength="150" placeholder="Walk-in customer""#)
            + &button("Select registered customer", "customer-lookup", "", "btn")
    };
    let detail = if quote {
        field("Valid until (optional)", "quote_valid", "date", &state.quote_valid, "")
            + &format!(r#"<label class="field"><span>Quotation notes</span><textarea name="quote_note" rows="2" maxlength="500">{}</textarea></label>"#, esc(&state.quote_note))
    } else {
        select("Payment account", "sale_account", &account_options(&state.accounts, &state.sale_account, "Choose an account"), false)
            + &field("Amount paid (PKR, optional)", "sale_paid", "number", &state.sale_paid, r#"inputmode="decimal" min="0" step="0.01" placeholder="Pay in full""#)
            + r#"<p class="field-hint">Enter zero for a credit sale. Select a registered customer for any unpaid balance.</p>"#
    };
    let label = if state.demo_guest() { "Preview only" } else if quote { "Create quotation" } else { "Complete sale" };
    let form = format!(r#"<form class="stack checkout" data-form="{}">{}{}{}{}<button type="submit" class="btn primary"{}>{}</button></form>"#,
        if quote { "quote" } else { "checkout" },
        if count > 0 { button("Bill discount", "bill-discount", "", "btn") } else { String::new() },
        summary, customer, detail, disabled(state.demo_guest() || count == 0 || state.busy || priced.is_none()), label);
    let cart = block(if quote { "Quotation items" } else { "Current sale" }, &format!("{} {}", count, if count == 1 { "unit" } else { "units" }), &(positions + &form));
    let last = if !quote && !state.last_receipt.is_null() {
        let id = s(&state.last_receipt, "id");
        format!(r#"<div class="notice success checkout-notice"><span>Sale {} completed. {}</span>{}</div>"#, val(&state.last_receipt, "reference"),
            route_button("View receipt", &format!("document/{}", id), "text-link"), extras::print_menu("document", id, "", false))
    } else { String::new() };
    format!(r#"{}{}<div class="split">{}<div id="cart" tabindex="-1">{}</div></div>{}"#, shortcuts, last, catalog(state, true), cart,
        if count == 0 { String::new() } else { button(&format!("View cart · {}", money(priced.map(|amount| amount.due).unwrap_or_default())), "cart", "", "btn primary cart-float") })
}

pub(super) fn discount_form(state: &State, id: &str) -> Option<(String, String)> {
    let (title, draft) = if id.is_empty() { ("Bill discount", &state.bill_discount) }
        else { ("Product discount", &state.cart.iter().find(|line| s(&line.product, "id") == id)?.discount) };
    let fields = select("Discount type", "mode", &(option("pkr", "PKR amount", &draft.mode) + &option("percent", "Percentage (%)", &draft.mode)), true)
        + &field("Discount value", "value", "number", &draft.value, r#"inputmode="decimal" min="0" step="0.01" placeholder="0""#);
    Some((title.into(), form("discount", id, &fields, "Apply discount")))
}
