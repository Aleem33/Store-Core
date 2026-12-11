use super::*;

pub(crate) fn cart_total(state: &State) -> Option<discounts::Totals> {
    let quote = state.selected() == "quote";
    if state.cart.is_empty() || state.cart.iter().any(|line| line.quantity < 1 || line.quantity > line.limit(quote)) { return None; }
    discounts::totals(&state.cart, &state.bill_discount, quote)
}
pub(crate) fn cart_line_amount(line: &SaleItem, quote: bool) -> String {
    let gross = line.unit_price(quote).checked_mul(line.quantity).filter(|value| *value >= 0);
    gross.and_then(|gross| line.discount.cents_off(gross).map(|off| money(gross - off))).unwrap_or_else(|| "—".into())
}
pub(crate) fn cart_button_label(state: &State) -> String {
    cart_total(state).map(|total| format!("View cart · {}", money(total.due))).unwrap_or_else(|| "View cart".into())
}
pub(crate) fn cart_summary(state: &State) -> String {
    let Some(total) = cart_total(state) else {
        return if state.cart.is_empty() { r#"<div class="total"><span>Total</span><strong>PKR 0.00</strong></div>"#.into() }
          else { r#"<p class="notice danger" role="status">Check quantities, batch stock, and discounts before continuing.</p>"#.into() };
    };
    let discounts = if total.line + total.bill > 0 { format!(
        r#"<div class="cart-discounts"><span>Subtotal <strong>{}</strong></span><span>Product discounts <strong>{}</strong></span><span>Bill discount <strong>{}</strong></span></div>"#,
        money(total.subtotal), money(total.line), money(total.bill))
    } else { String::new() };
    let credit = if state.selected() != "quote" && !state.sale_paid.is_empty() {
        discounts::minor_units(&state.sale_paid).filter(|paid| *paid < total.due).map(|paid|
            format!(r#"<div class="total due"><span>Customer balance</span><strong id="credit-amount">{}</strong></div>"#, money(total.due - paid))).unwrap_or_default()
    } else { String::new() };
    format!(r#"{}<div class="total"><span>Total</span><strong>{}</strong></div>{}"#, discounts, money(total.due), credit)
}
fn discount_fields(label: &str, value: &discounts::Draft, key: &str) -> String {
    let labels = option("pkr", "PKR", &value.mode) + &option("percent", "%", &value.mode);
    format!(r#"<div class="inline-discount"><label class="field"><span>{}</span><input type="number" data-cart-field="{}" name="discount_value" min="0" step="0.01" inputmode="decimal" placeholder="0" value="{}"></label><select aria-label="{} type" data-cart-field="{}" name="discount_mode">{}</select></div>"#,
        esc(label), key, esc(&value.value), esc(label), key, labels)
}
fn cart_row(item: &SaleItem, quote: bool) -> String {
    let name = s(&item.product, "name");
    let key = item.key.to_string();
    let batch = if quote { String::new() } else {
        let detail = if item.batch.is_null() { "Select a batch".into() }
            else { format!("Batch {} · {} available", s(&item.batch, "lot"), n(&item.batch, "available")) };
        format!(r#"<div class="cart-batch"><small>{}</small>{}</div>"#, esc(&detail), button("Change batch", "change-sale-batch", &key, "btn small"))
    };
    format!(r#"<div class="cart-row sale-line"><div class="cart-line-title"><div><strong data-literal>{}</strong><small>{} each</small></div><strong id="cart-line-{}">{}</strong></div>{}
      <div class="line-controls"><div class="stepper"><button type="button" data-act="minus-sale" data-value="{}" aria-label="Decrease {} quantity">−</button>
      <input type="number" name="quantity" data-cart-field="{}" inputmode="numeric" min="1" max="{}" step="1" aria-label="Quantity for {}" value="{}">
      <button type="button" data-act="plus-sale" data-value="{}" aria-label="Increase {} quantity">+</button></div>{}</div></div>"#,
      esc(name), money(item.unit_price(quote)), key, cart_line_amount(item, quote), batch,
      key, esc(name), key, item.limit(quote), esc(name), if item.quantity > 0 { item.quantity.to_string() } else { String::new() },
      key, esc(name), discount_fields("Product discount", &item.discount, &key))
}
pub(super) fn checkout(state: &State) -> String {
    let quote = state.selected() == "quote";
    let shortcuts = ["sales", "sale-returns", "purchases", "purchase-returns", "inventory", "batches", "finance", "customers", "quotations", "reports"].into_iter()
        .filter(|route| state.available(route)).map(|route| link(route, "")).collect::<String>();
    let shortcuts = format!(r#"<nav class="quick-nav" aria-label="Point of sale shortcuts">{}</nav>"#, shortcuts);
    let positions = if state.cart.is_empty() { empty("Your cart is empty", "Select a product or scan its barcode.") }
        else { state.cart.iter().map(|item| cart_row(item, quote)).collect::<String>() + &discount_fields("Bill discount", &state.bill_discount, "bill") };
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
    let form = format!(r#"<div id="cart-pricing">{}</div><form class="stack checkout" data-form="{}">{}{}<button id="submit-cart" type="submit" class="btn primary"{}>{}</button></form>"#,
        cart_summary(state), if quote { "quote" } else { "checkout" }, customer, detail,
        disabled(state.busy || cart_total(state).is_none()), if quote { "Create quotation" } else { "Complete sale" });
    let cart = block(if quote { "Quotation items" } else { "Current sale" }, "", &(positions + &form));
    let last = if !quote && !state.last_receipt.is_null() {
        let id = s(&state.last_receipt, "id");
        format!(r#"<div class="notice success checkout-notice"><span>Sale {} completed. {}</span>{}</div>"#, val(&state.last_receipt, "reference"),
            route_button("View receipt", &format!("document/{}", id), "text-link"), extras::print_menu("document", id, "", false))
    } else { String::new() };
    let float = if state.cart.is_empty() { String::new() } else { format!(r#"<button id="cart-float" type="button" class="btn primary cart-float" data-act="cart">{}</button>"#, cart_button_label(state)) };
    format!(r#"{}{}<div class="split">{}<div id="cart" tabindex="-1">{}</div></div>{}"#, shortcuts, last, catalog(state, true), cart, float)
}
