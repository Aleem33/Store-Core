use super::*;

#[derive(Clone)]
pub(super) struct Picker {
    product: Value,
    batches: Value,
    replace: Option<u32>,
}

pub(super) fn request_batch(product: Value, replace: Option<u32>) {
    if state(|state| state.selected() == "quote") { save_line(product, Value::Null, replace); return; }
    let (route, user_id) = state(|state| (state.route.clone(), s(&state.user, "id").to_owned()));
    let product_id = s(&product, "id").to_owned();
    let request_id = change(|state| {
        state.batch_request = state.batch_request.wrapping_add(1);
        state.batch_request
    });
    spawn_local(async move {
        let result = api("GET", &format!("/api/products/{}/sale-batches", query(&product_id)), Value::Null).await;
        if !state(|state| state.route == route && s(&state.user, "id") == user_id) { return; }
        match result {
            Ok(batches) => {
                let choices = rows(&batches);
                if choices.is_empty() { tell("No sellable batches are available for this product.", true); return; }
                if replace.is_none() {
                    // Use fresh stock counts so a batch that filled while this cart was open is never reused.
                    let (existing, product_in_cart) = state(|state| {
                        let line = state.cart.iter().filter(|line| s(&line.product, "id") == product_id)
                            .max_by_key(|line| line.batch_priority);
                        let existing = line.and_then(|line| choices.iter().find(|batch| {
                            s(batch, "id") == s(&line.batch, "id") && line.quantity < n(batch, "available").min(1_000_000)
                        }));
                        (existing, line.is_some())
                    });
                    if let Some(batch) = existing {
                        save_line(product, batch.clone(), None);
                        return;
                    }
                    if choices.len() == 1 && !product_in_cart {
                        save_line(product, choices[0].clone(), None);
                        return;
                    }
                }
                if !state(|state| state.batch_request == request_id) { return; }
                let mut list = String::new();
                let mut has_room = false;
                for batch in choices {
                    let capacity = n(batch, "available").min(1_000_000);
                    let available = if replace.is_none() {
                        let in_cart = state(|state| state.cart.iter().find(|line| s(&line.batch, "id") == s(batch, "id"))
                            .map_or(0, |line| line.quantity));
                        (capacity - in_cart).max(0)
                    } else { capacity };
                    if replace.is_none() && available == 0 { continue; }
                    has_room = true;
                    let label = format!("Batch {} · {} available · {} each", s(batch, "lot"), available, money(n(batch, "sale_cents")));
                    let expiry = if s(batch, "expiry").is_empty() { "No expiry recorded".to_owned() }
                        else { format!("Expires {}", display_date(s(batch, "expiry"))) };
                    list += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>{}</small></div>{}</div>"#,
                        esc(&label), esc(&expiry), ui::button("Select batch", "choose-batch", s(batch, "id"), "btn small"));
                }
                if !has_room { tell("All available units for this product are already in the cart.", true); return; }
                let heading = format!("Select batch for {}", s(&product, "name"));
                change(|state| state.batch_picker = Some(Picker { product, batches, replace }));
                show_dialog(&heading, &list);
            }
            Err(error) => failed(error),
        }
    });
}

pub(super) fn choose_batch(id: &str) {
    let picked = state(|state| {
        let picker = state.batch_picker.as_ref()?;
        let batch = rows(&picker.batches).iter().find(|batch| s(batch, "id") == id)?;
        Some((picker.product.clone(), batch.clone(), picker.replace))
    });
    if let Some((product, batch, replace)) = picked {
        if save_line(product, batch, replace) {
            change(|state| state.batch_picker = None);
            close_dialog();
        }
    }
}

fn save_line(product: Value, batch: Value, replace: Option<u32>) -> bool {
    let result = change(|state| {
        let limit = if batch.is_null() { 1_000_000 } else { n(&batch, "available").min(1_000_000) };
        let matching = state.cart.iter().position(|line| {
            s(&line.product, "id") == s(&product, "id") && s(&line.batch, "id") == s(&batch, "id")
        });
        state.line_sequence = state.line_sequence.wrapping_add(1);
        let priority = state.line_sequence;
        if let Some(key) = replace {
            let Some(position) = state.cart.iter().position(|line| line.key == key) else { return Err("This line is no longer in the cart."); };
            if matching.is_some_and(|other| position != other) { return Err("That batch already has a separate line in this cart."); }
            let line = &mut state.cart[position];
            if line.quantity > limit { return Err("This batch has fewer units than the quantity on this line."); }
            line.batch = batch;
            line.batch_priority = priority;
        } else if let Some(position) = matching {
            let line = &mut state.cart[position];
            if line.quantity >= limit { return Err("The selected batch has no more available units."); }
            line.quantity = (line.quantity + 1).max(1);
            line.product = product;
            line.batch = batch;
            line.batch_priority = priority;
        } else {
            if state.cart.len() >= 100 { return Err("The cart can hold up to 100 lines."); }
            state.cart.push(SaleItem { key: priority, batch_priority: priority, product, batch, quantity: 1, discount: discounts::Draft::default() });
        }
        Ok(())
    });
    match result {
        Ok(()) => { render(); true }
        Err(message) => { tell(message, true); false }
    }
}
pub(super) fn adjust(key: u32, increment: i64) {
    let changed = change(|state| {
        let quote = state.selected() == "quote";
        let Some(index) = state.cart.iter().position(|line| line.key == key) else { return false; };
        let line = &mut state.cart[index];
        let quantity = (line.quantity + increment).max(if increment > 0 { 1 } else { 0 });
        if quantity > line.limit(quote) { return false; }
        if quantity == 0 { state.cart.remove(index); }
        else { line.quantity = quantity; }
        true
    });
    if changed { render(); }
    else { tell("The selected batch has no more available units.", true); }
}
pub(super) fn edit(target: &Element, name: &str, value: String) -> bool {
    let Some(kind) = target.get_attribute("data-cart-field") else { return false; };
    change(|state| {
        if kind == "bill" {
            if name == "discount_mode" { state.bill_discount.mode = value; }
            else { state.bill_discount.value = value; }
        } else if let Ok(key) = kind.parse::<u32>() {
            if let Some(line) = state.cart.iter_mut().find(|line| line.key == key) {
                match name {
                    "quantity" => line.quantity = value.parse().unwrap_or_default(),
                    "discount_mode" => line.discount.mode = value,
                    "discount_value" => line.discount.value = value,
                    _ => {}
                }
            }
        }
    });
    refresh_totals();
    true
}
pub(super) fn refresh_totals() {
    state(|state| {
        if let Some(summary) = element("cart-pricing") { summary.set_inner_html(&ui::cart_summary(state)); }
        if let Some(command) = element("submit-cart") {
            if ui::cart_total(state).is_some() && !state.busy { let _ = command.remove_attribute("disabled"); }
            else { let _ = command.set_attribute("disabled", ""); }
        }
        if let Some(action) = element("cart-float") { action.set_text_content(Some(&ui::cart_button_label(state))); }
        for line in &state.cart {
            if let Some(price) = element(&format!("cart-line-{}", line.key)) {
                price.set_text_content(Some(&ui::cart_line_amount(line, state.selected() == "quote")));
            }
        }
    });
}
