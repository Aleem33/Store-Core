use super::*;
use web_sys::HtmlSelectElement;

pub(super) fn input(event: Event) {
    let Some(field) = event_target(&event) else { return; };
    let name = field.get_attribute("name").unwrap_or_default();
    let value = if let Some(input) = field.dyn_ref::<HtmlInputElement>() { input.value() }
        else if let Some(select) = field.dyn_ref::<HtmlSelectElement>() { select.value() }
        else { return; };
    match name.as_str() {
        "sale_contact" => change(|state| state.sale_contact = value),
        "sale_account" => change(|state| state.sale_account = value),
        "supplier" => change(|state| state.supplier = value),
        "purchase_account" => change(|state| state.purchase_account = value),
        "kind" if element("transfer-to").is_some() => {
            if let Some(destination) = element("transfer-to") {
                if value == "transfer" { let _ = destination.remove_attribute("hidden"); }
                else { let _ = destination.set_attribute("hidden", ""); }
            }
        }
        _ => {}
    }
}

fn add_sale(product: Value) {
    let stock = n(&product, "stock");
    let item = s(&product, "id").to_owned();
    let outcome = change(|state| {
        if let Some(line) = state.cart.iter_mut().find(|line| s(&line.product, "id") == item) {
            if line.quantity >= stock { return false; }
            line.quantity += 1;
            line.product = product;
        } else {
            if stock <= 0 || state.cart.len() >= 100 { return false; }
            state.cart.push(SaleItem { product, quantity: 1 });
        }
        true
    });
    if outcome { render(); }
    else { tell("Check available stock or the 100-item cart limit.", true); }
}

fn adjust_sale(id: &str, delta: i64) {
    let product = state(|state| state.cart.iter().find(|item| s(&item.product, "id") == id).map(|item| item.product.clone()));
    if delta > 0 {
        if let Some(product) = product { add_sale(product); }
    } else {
        change(|state| {
            if let Some(line) = state.cart.iter_mut().find(|item| s(&item.product, "id") == id) { line.quantity -= 1; }
            state.cart.retain(|line| line.quantity > 0);
        });
        render();
    }
}

async fn find_barcode(value: &str) -> Result<Option<Value>, ApiError> {
    let data = api("GET", &format!("/api/products?barcode={}", query(value)), Value::Null).await?;
    Ok(rows(&data).first().cloned())
}

fn scan(pos: bool, target: String) {
    let callback = Closure::<dyn FnMut(String)>::new(move |code: String| {
        if !pos {
            if let Some(field) = element(&target).and_then(|item| item.dyn_into::<HtmlInputElement>().ok()) { field.set_value(&code); }
        } else {
            spawn_local(async move {
                match find_barcode(&code).await {
                    Ok(Some(product)) if state(|state| state.page_name() == "pos") => add_sale(product),
                    Ok(_) => tell("No matching active product was found.", true),
                    Err(error) => failed(error),
                }
            });
        }
    });
    let _ = open_camera(callback.as_ref().unchecked_ref());
    SCAN_CALLBACK.with(|prior| *prior.borrow_mut() = Some(callback));
}

fn open(action: &str, id: &str) {
    if let Some((title, form)) = state(|state| ui::dialog_content(state, action, id)) { show_dialog(&title, &form); }
}
fn batch_events(value: &str) {
    let (batch, page) = value.split_once(':').unwrap_or((value, "1"));
    let batch = batch.to_owned();
    let page = page.parse::<i64>().unwrap_or(1);
    spawn_local(async move {
        match api("GET", &format!("/api/batches/{}/events?page={}", query(&batch), page), Value::Null).await {
            Ok(data) => {
                let mut entries = String::new();
                for item in rows(&data) {
                    entries += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>{} · {}</small></div><strong>{:+}</strong></div>"#,
                        val(item, "reason"), val(item, "actor"), iso_date(s(item, "created_at")), n(item, "delta"));
                }
                if entries.is_empty() { entries = ui::empty("No manual adjustments", "Stock changes from sales and purchases appear on their documents."); }
                if page > 1 {
                    entries += &ui::button("Previous", "batch-events", &format!("{}:{}", batch, page - 1), "btn small");
                }
                if data["more"] == true {
                    entries += &ui::button("Next", "batch-events", &format!("{}:{}", batch, page + 1), "btn small");
                }
                show_dialog("Batch adjustments", &entries);
            }
            Err(error) => failed(error),
        }
    });
}
fn document_dialog(action: &str) {
    let action = action.to_owned();
    let record = state(|state| s(&state.data, "id").to_owned());
    if action == "return" && state(|state| s(&state.data, "kind") == "sale" || !s(&state.data, "account_id").is_empty()) {
        open(&action, &record);
        return;
    }
    spawn_local(async move {
        match api("GET", "/api/accounts", Value::Null).await {
            Ok(accounts) if state(|state| state.page_name() == "document" && s(&state.data, "id") == record) => {
                change(|state| state.accounts = accounts);
                open(&action, &record);
            }
            Ok(_) => {}
            Err(error) => failed(error),
        }
    });
}
pub(super) fn click(event: Event) {
    let Some(element) = event_target(&event) else { return; };
    if element.closest("#dialog a").ok().flatten().is_some() { close_dialog(); }
    let Some(control) = element.closest("[data-act]").ok().flatten() else { return; };
    let action = control.get_attribute("data-act").unwrap_or_default();
    let value = control.get_attribute("data-value").unwrap_or_default();
    match action.as_str() {
        "menu" => show_dialog("Modules", &state(ui::menu)),
        "close" => close_dialog(),
        "retry" => reload(),
        "cart" => { if let Some(cart) = super::element("cart") { cart.scroll_into_view(); focus("cart"); } }
        "page" => {
            if let Ok(page) = value.parse() {
                change(|state| state.page = page);
                reload();
            }
        }
        "logout" => spawn_local(async {
            match api("POST", "/api/logout", json!({})).await {
                Ok(_) => clear_session(),
                Err(error) => failed(error),
            }
        }),
        "add-sale" => {
            if let Some(item) = state(|state| rows(&state.data).iter().find(|row| s(row, "id") == value).cloned()) { add_sale(item); }
        }
        "plus-sale" => adjust_sale(&value, 1),
        "minus-sale" => adjust_sale(&value, -1),
        "scan-pos" => scan(true, String::new()),
        "scan-field" => scan(false, value),
        "print" => { let _ = window().print(); }
        "batch-events" => batch_events(&value),
        "return" | "pay" => document_dialog(&action),
        "remove-receive" => {
            if let Ok(index) = value.parse::<usize>() {
                change(|state| { if index < state.purchase.len() { state.purchase.remove(index); } });
                render();
            }
        }
        _ => open(&action, &value),
    }
}

async fn search_products(value: String, is_pos: bool) {
    if is_pos && !value.trim().is_empty() {
        let generation = state(|state| state.generation);
        let result = find_barcode(value.trim()).await;
        if !state(|state| state.generation == generation) { return; }
        match result {
            Ok(Some(product)) => { add_sale(product); focus("catalog-search"); return; }
            Err(error) => { failed(error); return; }
            _ => {}
        }
    }
    change(|state| { state.query = value.trim().to_owned(); state.page = 1; });
    reload();
}

fn error_in_form(form: &HtmlFormElement, message: &str) {
    if let Some(existing) = form.query_selector(".form-error").ok().flatten() { existing.remove(); }
    let _ = form.insert_adjacent_html("afterbegin", &format!(r#"<p class="notice danger form-error" role="alert">{}</p>"#, esc(message)));
}
fn enable_submit(form: &HtmlFormElement, enabled: bool) {
    if let Some(control) = form.query_selector("button[type=submit]").ok().flatten() {
        if enabled { let _ = control.remove_attribute("disabled"); }
        else { let _ = control.set_attribute("disabled", ""); }
    }
}
fn local_purchase_item(form: &HtmlFormElement, id: &str, mut body: Value) {
    if let Some(product) = state(|state| rows(&state.data).iter().find(|row| s(row, "id") == id).cloned()) {
        if change(|state| {
            if state.purchase.len() >= 100 { return false; }
            body["product_id"] = json!(id);
            state.purchase.push(PurchaseItem { fields: body, product });
            true
        }) {
            close_dialog();
            render();
        } else { error_in_form(form, "A purchase can contain up to 100 items."); }
    }
}

fn mutation(action: &str, id: &str) -> Option<(&'static str, String, &'static str)> {
    let (method, path, success) = match action {
        "login" => ("POST", "/api/login".into(), ""),
        "password" => ("POST", "/api/password".into(), "Password saved."),
        "checkout" => ("POST", "/api/sales".into(), "Sale completed."),
        "purchase" => ("POST", "/api/purchases".into(), "Purchase recorded."),
        "new-product" => ("POST", "/api/products".into(), "Product added."),
        "edit-product" => ("PUT", format!("/api/products/{}", query(id)), "Product updated."),
        "edit-batch" => ("PUT", format!("/api/batches/{}", query(id)), "Batch updated."),
        "new-staff" => ("POST", "/api/staff".into(), "Staff account created."),
        "edit-staff" => ("PUT", format!("/api/staff/{}", query(id)), "Staff access saved."),
        "reset-staff" => ("POST", format!("/api/staff/{}/reset", query(id)), "Staff password reset."),
        "new-store" => ("POST", "/api/platform/stores".into(), "Store registered."),
        "edit-store" => ("PUT", format!("/api/platform/stores/{}", query(id)), "Subscription updated."),
        "reset-owner" => ("POST", format!("/api/platform/stores/{}/reset", query(id)), "Owner password reset."),
        "payment" => ("PUT", "/api/platform/payment".into(), "Payment details saved."),
        "new-account" => ("POST", "/api/accounts".into(), "Account added."),
        "ledger" => ("POST", "/api/ledger".into(), "Entry recorded."),
        "return" => ("POST", format!("/api/documents/{}/return", query(id)), "Return recorded."),
        "pay" => ("POST", format!("/api/documents/{}/pay", query(id)), "Payment recorded."),
        _ => return None,
    };
    Some((method, path, success))
}
fn prepare(action: &str, body: &mut Value) -> Result<(), &'static str> {
    match action {
        "password" => { if s(body, "new_password") != s(body, "confirm_password") { return Err("New passwords do not match."); } }
        "edit-product" => body["enabled"] = json!(s(body, "enabled") == "1"),
        "new-staff" | "edit-staff" => {
            if action == "edit-staff" { body["enabled"] = json!(s(body, "enabled") == "1"); }
            body["permissions"] = json!(["pos", "sales", "purchases", "inventory", "finance"].into_iter()
                .filter(|key| s(body, key) == "1").collect::<Vec<_>>());
        }
        "checkout" => {
            body["account_id"] = body["sale_account"].clone();
            body["contact"] = body["sale_contact"].clone();
            body["items"] = state(|state| Value::Array(state.cart.iter().map(|line| json!({
                "product_id": s(&line.product, "id"), "quantity": line.quantity
            })).collect()));
        }
        "purchase" => {
            body["account_id"] = body["purchase_account"].clone();
            body["contact"] = body["supplier"].clone();
            body["items"] = state(|state| Value::Array(state.purchase.iter().map(|line| line.fields.clone()).collect()));
        }
        "return" => {
            let Some(entries) = body.as_object() else { return Err("Enter a return quantity."); };
            let values = entries.iter().filter_map(|(key, value)| {
                let line = key.strip_prefix("return_")?;
                let count = value.as_str()?.parse::<i64>().ok()?;
                (count > 0).then(|| json!({ "line_id": line, "quantity": count }))
            }).collect::<Vec<_>>();
            if values.is_empty() { return Err("Enter a return quantity."); }
            body["items"] = Value::Array(values);
        }
        _ => {}
    }
    Ok(())
}
async fn payment_image(form: &HtmlFormElement, body: &mut Value) -> Result<(), String> {
    if let Some(field) = get_field(form, "qr") {
        let value = JsFuture::from(read_image(&field)).await
            .map_err(|error| js_sys::Reflect::get(&error, &JsValue::from_str("message"))
                .ok().and_then(|value| value.as_string()).unwrap_or_else(|| "The QR image could not be read.".into()))?;
        let data = value.as_string().unwrap_or_default();
        if !data.is_empty() { body["qr"] = json!(data); }
        else if s(body, "remove_qr") == "1" { body["qr"] = json!(""); }
    }
    Ok(())
}
async fn apply(action: &str, data: Value) {
    match action {
        "login" => { change(|state| { state.user = data; state.inline_error.clear(); }); navigate(); }
        "password" => sync_session().await,
        "checkout" => {
            change(|state| { state.cart.clear(); state.sale_contact.clear(); state.last_receipt = data; });
            reload();
        }
        "purchase" => {
            change(|state| { state.purchase.clear(); state.supplier.clear(); state.purchase_account.clear(); });
            go(&format!("document/{}", s(&data, "id")));
        }
        "return" => { close_dialog(); go(&format!("document/{}", s(&data, "id"))); }
        _ => { close_dialog(); reload(); }
    }
}
pub(super) fn submit(event: Event) {
    let Some(form) = event_target(&event).and_then(|node| node.dyn_into::<HtmlFormElement>().ok()) else { return; };
    let Some(action) = form.get_attribute("data-form") else { return; };
    event.prevent_default();
    if state(|state| state.busy) { return; }
    let id = form.get_attribute("data-value").unwrap_or_default();
    let mut body = extract(&form);
    if action == "search" {
        let value = s(&body, "q").to_owned();
        let pos = state(|state| state.page_name() == "pos");
        spawn_local(search_products(value, pos));
        return;
    }
    if action == "purchase-item" { local_purchase_item(&form, &id, body); return; }
    let Some((method, path, success)) = mutation(&action, &id) else { return; };
    if let Err(error) = prepare(&action, &mut body) { error_in_form(&form, error); return; }
    change(|state| state.busy = true);
    enable_submit(&form, false);
    spawn_local(async move {
        if action == "payment" {
            if let Err(error) = payment_image(&form, &mut body).await {
                enable_submit(&form, true);
                change(|state| state.busy = false);
                error_in_form(&form, &error);
                return;
            }
        }
        let result = api(method, &path, body).await;
        change(|state| state.busy = false);
        enable_submit(&form, true);
        match result {
            Ok(data) => {
                apply(&action, data).await;
                if !success.is_empty() { tell(success, false); }
            }
            Err(error) if error.status == 401 && action != "login" => failed(error),
            Err(error) if error.status == 423 => { sync_session().await; tell(&error.message, true); }
            Err(error) => {
                error_in_form(&form, &error.message);
                if !form.is_connected() { tell(&error.message, true); render(); }
            }
        }
    });
}
