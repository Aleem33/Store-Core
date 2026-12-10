use super::*;
use web_sys::{HtmlSelectElement, HtmlTextAreaElement};

pub(super) fn input(event: Event) {
    let Some(field) = event_target(&event) else { return; };
    let name = field.get_attribute("name").unwrap_or_default();
    let value = if let Some(input) = field.dyn_ref::<HtmlInputElement>() { input.value() }
        else if let Some(select) = field.dyn_ref::<HtmlSelectElement>() { select.value() }
        else if let Some(textarea) = field.dyn_ref::<HtmlTextAreaElement>() { textarea.value() }
        else { return; };
    if cart::edit(&field, &name, value.clone()) { return; }
    if event.type_() == "input" {
        if let Some(kind) = field.get_attribute("data-live-search") {
            schedule_search(&field, &kind, value);
            return;
        }
    }
    match name.as_str() {
        "invoice_image" if event.type_() == "change" => {
            if !value.is_empty() {
                if let Ok(input) = field.dyn_into::<HtmlInputElement>() { purchase_scan::read(input); }
            }
        }
        "invoice_product_query" if event.type_() == "input" => purchase_scan::lookup(value),
        "invoice_number" => change(|state| state.invoice_number = value),
        "invoice_date" => change(|state| state.invoice_date = value),
        "sale_contact" => change(|state| state.sale_contact = value),
        "sale_account" => change(|state| state.sale_account = value),
        "sale_paid" => { change(|state| state.sale_paid = value); cart::refresh_totals(); }
        "quote_valid" => change(|state| state.quote_valid = value),
        "quote_note" => change(|state| state.quote_note = value),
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
                    Ok(Some(product)) if state(|state| state.page_name() == "pos") => cart::request_batch(product, None),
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
                    entries += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>{} · {}</small></div><div class="row-actions"><strong>{:+}</strong>{}</div></div>"#,
                        val(item, "reason"), val(item, "actor"), iso_date(s(item, "created_at")), n(item, "delta"), ui::extras::print_menu("stock", s(item, "id"), "", false));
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
fn lookup_customers(q: String, page: i64) {
    let generation = change(|state| {
        state.lookup_q = q.clone();
        state.lookup_generation = state.lookup_generation.wrapping_add(1);
        state.lookup_generation
    });
    spawn_local(async move {
        let result = api("GET", &format!("/api/customers?lookup=1&q={}&page={}", query(&q), page), Value::Null).await;
        if !state(|state| state.page_name() == "pos" && state.lookup_generation == generation) { return; }
        match result {
            Ok(data) => {
                show_dialog("Select customer", &ui::extras::customer_picker(&q, &data));
                change(|state| state.lookup = data);
            }
            Err(error) => failed(error),
        }
    });
}
fn schedule_search(target: &Element, kind: &str, value: String) {
    if kind == "customer" {
        let generation = change(|state| {
            state.lookup_q = value.clone();
            state.lookup_generation = state.lookup_generation.wrapping_add(1);
            state.lookup_generation
        });
        spawn_local(async move {
            let _ = JsFuture::from(wait_to_search()).await;
            if state(|state| state.lookup_generation == generation) && dialog().is_some_and(|dialog| dialog.open()) {
                lookup_customers(value, 1);
            }
        });
        return;
    }
    let report_dates = if kind == "report" {
        let form = target.closest("form").ok().flatten().and_then(|form| form.dyn_into::<HtmlFormElement>().ok());
        form.map(|form| {
            let data = extract(&form);
            (s(&data, "from").to_owned(), s(&data, "to").to_owned())
        })
    } else { None };
    let generation = change(|state| {
        state.query = value;
        state.page = 1;
        state.generation = state.generation.wrapping_add(1);
        state.search_generation = state.search_generation.wrapping_add(1);
        if let Some((from, to)) = report_dates {
            if from.is_empty() || from <= to { state.report_from = from; state.report_to = to; }
        }
        state.search_generation
    });
    spawn_local(async move {
        let _ = JsFuture::from(wait_to_search()).await;
        if state(|state| state.search_generation == generation) { reload(); }
    });
}
pub(super) fn click(event: Event) {
    let Some(element) = event_target(&event) else { return; };
    if element.closest(r##"#dialog a[href^="#/"]"##).ok().flatten().is_some() { close_dialog(); }
    let Some(control) = element.closest("[data-act]").ok().flatten() else { return; };
    let action = control.get_attribute("data-act").unwrap_or_default();
    let value = control.get_attribute("data-value").unwrap_or_default();
    match action.as_str() {
        "menu" => show_dialog("Modules", &state(ui::menu)),
        "close" => {
            change(|state| { state.lookup_generation = state.lookup_generation.wrapping_add(1); });
            close_dialog();
        }
        "retry" => reload(),
        "cart" => { if let Some(cart) = super::element("cart") { cart.scroll_into_view(); focus("cart"); } }
        "try-demo" | "open-demo-mart" | "return-platform" => {
            if state(|state| state.busy) { return; }
            let (path, route) = match action.as_str() {
                "try-demo" => ("/api/demo/start", "pos"),
                "open-demo-mart" => ("/api/platform/demo", "pos"),
                _ => ("/api/demo/return", "platform"),
            };
            change(|state| { state.busy = true; state.inline_error.clear(); });
            if path == "/api/demo/start" { let _ = control.set_attribute("disabled", ""); }
            spawn_local(async move {
                let result = api("POST", path, json!({})).await;
                change(|state| state.busy = false);
                match result {
                    Ok(user) => switch_session(user, route),
                    Err(error) if path == "/api/demo/start" => {
                        change(|state| state.inline_error = error.message);
                        render();
                    }
                    Err(error) => failed(error),
                }
            });
        }
        "customer-lookup" => lookup_customers(String::new(), 1),
        "lookup-page" => lookup_customers(state(|state| state.lookup_q.clone()), value.parse().unwrap_or(1)),
        "choose-customer" => {
            change(|state| {
                if let Some(customer) = rows(&state.lookup).iter().find(|row| s(row, "id") == value) { state.sale_customer = customer.clone(); }
                state.lookup_generation = state.lookup_generation.wrapping_add(1);
            });
            close_dialog();
            render();
        }
        "remove-customer" => { change(|state| state.sale_customer = Value::Null); render(); }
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
            if let Some(item) = state(|state| rows(&state.data).iter().find(|row| s(row, "id") == value).cloned()) { cart::request_batch(item, None); }
        }
        "change-sale-batch" => {
            if let Ok(key) = value.parse::<u32>() {
                if let Some(product) = state(|state| state.cart.iter().find(|line| line.key == key).map(|line| line.product.clone())) {
                    cart::request_batch(product, Some(key));
                }
            }
        }
        "choose-batch" => cart::choose_batch(&value),
        "plus-sale" | "minus-sale" => {
            if let Ok(key) = value.parse() { cart::adjust(key, if action == "plus-sale" { 1 } else { -1 }); }
        }
        "scan-purchase" => purchase_scan::open(),
        "prepare-purchase-ocr" => prepare_purchase_scanner(),
        "review-invoice-item" => { if let Ok(index) = value.parse() { purchase_scan::open_item(index); } }
        "choose-invoice-product" => purchase_scan::choose_product(&value),
        "skip-invoice-item" => { if let Ok(index) = value.parse() { purchase_scan::skip(index); } }
        "clear-invoice-scan" => purchase_scan::clear(),
        "scan-pos" => scan(true, String::new()),
        "scan-field" => scan(false, value),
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
            Ok(Some(product)) => {
                change(|state| { state.query.clear(); state.page = 1; });
                if let Some(search) = element("catalog-search").and_then(|field| field.dyn_into::<HtmlInputElement>().ok()) {
                    search.set_value("");
                }
                cart::request_batch(product, None);
                reload();
                focus("catalog-search");
                return;
            }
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
        "quote" => ("POST", "/api/quotations".into(), "Quotation created."),
        "new-customer" | "pos-customer" => ("POST", "/api/customers".into(), "Customer created."),
        "edit-customer" => ("PUT", format!("/api/customers/{}", query(id)), "Customer saved."),
        "collect-debt" => ("POST", format!("/api/customers/{}/payments", query(id)), "Customer payment recorded."),
        "close-cash" => ("POST", "/api/cash-closings".into(), "Cash closing recorded."),
        "receipt-settings" => ("PUT", "/api/receipt-settings".into(), "Receipt settings saved."),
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
        "upload-receipt" => ("POST", "/api/subscription/receipts".into(), "Payment receipt submitted."),
        "review-receipt" => ("PUT", format!("/api/platform/payment-receipts/{}", query(id)), "Payment review saved."),
        "delete-store" => ("DELETE", format!("/api/platform/stores/{}", query(id)), "Store deleted."),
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
        "receipt-settings" => { body["auto_print"] = json!(s(body, "auto_print") == "1"); }
        "checkout" | "quote" => {
            if state(|state| ui::cart_total(state).is_none()) { return Err("Review the quantities, batches and discounts."); }
            body["account_id"] = body["sale_account"].clone();
            body["contact"] = json!(state(|state| state.sale_contact.clone()));
            body["customer_id"] = state(|state| state.sale_customer["id"].clone());
            body["paid"] = body["sale_paid"].clone();
            body["valid_until"] = body["quote_valid"].clone();
            body["notes"] = body["quote_note"].clone();
            body["discount"] = state(|state| state.bill_discount.payload());
            body["items"] = state(|state| Value::Array(state.cart.iter().map(|line| json!({
                "product_id": s(&line.product, "id"), "batch_id": s(&line.batch, "id"), "unit_cents": line.unit_price(false), "quantity": line.quantity, "discount": line.discount.payload()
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
async fn read_upload(form: &HtmlFormElement, body: &mut Value, receipt: bool) -> Result<(), String> {
    let key = if receipt { "receipt" } else { "qr" };
    let field = get_field(form, key).ok_or("Choose a file to upload.")?;
    let value = JsFuture::from(read_image(&field, receipt)).await
        .map_err(|error| js_sys::Reflect::get(&error, &JsValue::from_str("message"))
            .ok().and_then(|value| value.as_string()).unwrap_or_else(|| "The file could not be read.".into()))?;
    let data = value.as_string().unwrap_or_default();
    if !data.is_empty() { body[key] = json!(data); }
    else if receipt { return Err("Choose a payment receipt to upload.".into()); }
    else if s(body, "remove_qr") == "1" { body[key] = json!(""); }
    Ok(())
}
async fn apply(action: &str, data: Value) {
    match action {
        "login" => { change(|state| { state.user = data; state.inline_error.clear(); }); navigate(); }
        "password" | "receipt-settings" => sync_session().await,
        "checkout" | "quote" => {
            let quotation = action == "quote";
            let route = format!("quotation/{}", s(&data, "id"));
            if !quotation {
                let print = &data["print"];
                let receipt_id = s(&data, "id");
                let paper = s(print, "paper");
                let path = if print["auto_print"] == true && !receipt_id.is_empty() {
                    format!("/api/print/document/{}?paper={}&auto=1", query(receipt_id), query(paper))
                } else { String::new() };
                complete_receipt_print(&path);
            }
            change(|state| {
                state.cart.clear();
                state.sale_contact.clear();
                state.sale_customer = Value::Null;
                state.sale_paid.clear();
                state.quote_valid.clear();
                state.quote_note.clear();
                state.bill_discount = discounts::Draft::default();
                if !quotation { state.last_receipt = data; }
            });
            if quotation { go(&route); } else { reload(); }
        }
        "pos-customer" => {
            change(|state| state.sale_customer = data);
            close_dialog();
            render();
        }
        "purchase" => {
            change(|state| {
                state.purchase.clear();
                state.supplier.clear();
                state.purchase_account.clear();
                state.invoice_number.clear();
                state.invoice_date.clear();
                state.scan_invoice = Value::Null;
                state.scan_products = Value::Null;
            });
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
        change(|state| state.search_generation = state.search_generation.wrapping_add(1));
        let pos = state(|state| state.page_name() == "pos");
        spawn_local(search_products(value, pos));
        return;
    }
    if action == "purchase-item" { local_purchase_item(&form, &id, body); return; }
    if action == "confirm-invoice-item" {
        let added = change(|state| {
            if state.purchase.len() >= 100 { return false; }
            let Some(item) = purchase_scan::take_item(state, &id, body) else { return false; };
            state.purchase.push(item);
            true
        });
        if added { close_dialog(); render(); }
        else { error_in_form(&form, "This purchase cannot accept another item. Check the item and the 100-item limit."); }
        return;
    }
    if action == "edit-receive-item" {
        if let Ok(index) = id.parse::<usize>() {
            change(|state| {
                if let Some(item) = state.purchase.get_mut(index) {
                    body["product_id"] = item.fields["product_id"].clone();
                    item.fields = body;
                }
            });
            close_dialog();
            render();
        }
        return;
    }
    if action == "purchase" && state(|state| !rows(&state.scan_invoice).is_empty()) {
        error_in_form(&form, "Review or skip the remaining scanned items before saving.");
        return;
    }
    if action == "customer-lookup" { lookup_customers(s(&body, "q").trim().into(), 1); return; }
    if action == "report-filter" {
        let from = s(&body, "from");
        let to = s(&body, "to");
        if !from.is_empty() && from > to { error_in_form(&form, "The start date must be on or before the end date."); return; }
        change(|state| {
            state.query = s(&body, "q").trim().into();
            state.report_from = from.into();
            state.report_to = to.into();
        });
        reload();
        return;
    }
    if action == "payment-filter" {
        change(|state| {
            state.payment_month = s(&body, "month").into();
            state.payment_status = s(&body, "status").into();
            state.page = 1;
        });
        reload();
        return;
    }
    let Some((method, path, success)) = mutation(&action, &id) else { return; };
    if let Err(error) = prepare(&action, &mut body) { error_in_form(&form, error); return; }
    if action == "checkout" && state(|state| state.user["auto_print"] == true) { prepare_receipt_print(); }
    change(|state| state.busy = true);
    enable_submit(&form, false);
    spawn_local(async move {
        if ["payment", "upload-receipt"].contains(&action.as_str()) {
            if let Err(error) = read_upload(&form, &mut body, action == "upload-receipt").await {
                enable_submit(&form, true);
                change(|state| state.busy = false);
                error_in_form(&form, &error);
                return;
            }
        }
        let result = api(method, &path, body).await;
        if action == "checkout" && result.is_err() { complete_receipt_print(""); }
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
