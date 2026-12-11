mod actions;
mod ui;
mod discounts;
mod cart;
mod purchase_scan;

use js_sys::{Array, Promise};
use serde_json::{json, Value};
use std::cell::RefCell;
use wasm_bindgen::{prelude::*, JsCast};
use wasm_bindgen_futures::{spawn_local, JsFuture};
use web_sys::{Document, Element, Event, HtmlDialogElement, HtmlElement, HtmlFormElement, HtmlInputElement, Window};

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = StoreCore, js_name = request)]
    fn request(method: &str, path: &str, data: &str) -> Promise;
    #[wasm_bindgen(js_namespace = StoreCore, js_name = tell)]
    fn tell(message: &str, error: bool);
    #[wasm_bindgen(js_namespace = StoreCore, js_name = date)]
    fn display_date(iso: &str) -> String;
    #[wasm_bindgen(js_namespace = StoreCore, js_name = scan)]
    fn open_camera(callback: &js_sys::Function) -> Promise;
    #[wasm_bindgen(js_namespace = StoreCore, js_name = image)]
    fn read_image(input: &HtmlInputElement, receipt: bool) -> Promise;
    #[wasm_bindgen(js_namespace = StoreCore, js_name = readInvoice)]
    fn read_invoice(input: &HtmlInputElement) -> Promise;
    #[wasm_bindgen(js_namespace = StoreCore, js_name = preparePurchaseScanner)]
    fn prepare_purchase_scanner();
    #[wasm_bindgen(js_namespace = StoreCore, js_name = prepareReceiptPrint)]
    fn prepare_receipt_print();
    #[wasm_bindgen(js_namespace = StoreCore, js_name = completeReceiptPrint)]
    fn complete_receipt_print(path: &str);
    #[wasm_bindgen(js_namespace = StoreCore, js_name = renderMarkup)]
    fn render_markup(element: &Element, markup: &str);
    #[wasm_bindgen(js_namespace = StoreCore, js_name = waitToSearch)]
    fn wait_to_search() -> Promise;
}

#[derive(Clone)]
struct SaleItem {
    key: u32,
    batch_priority: u32,
    product: Value,
    batch: Value,
    quantity: i64,
    discount: discounts::Draft,
}
impl SaleItem {
    fn unit_price(&self, quote: bool) -> i64 {
        if quote || self.batch["sale_cents"].is_null() { n(&self.product, "price_cents") }
        else { n(&self.batch, "sale_cents") }
    }
    fn limit(&self, quote: bool) -> i64 {
        if quote { 1_000_000 } else { n(&self.batch, "available").min(1_000_000) }
    }
}
#[derive(Clone)]
struct PurchaseItem {
    product: Value,
    fields: Value,
}
#[derive(Default)]
struct State {
    user: Value,
    route: String,
    data: Value,
    accounts: Value,
    last_receipt: Value,
    query: String,
    page: i64,
    generation: u32,
    search_generation: u32,
    lookup_generation: u32,
    line_sequence: u32,
    batch_request: u32,
    batch_picker: Option<cart::Picker>,
    loading: bool,
    busy: bool,
    problem: String,
    inline_error: String,
    cart: Vec<SaleItem>,
    sale_contact: String,
    sale_account: String,
    sale_customer: Value,
    sale_paid: String,
    quote_valid: String,
    quote_note: String,
    bill_discount: discounts::Draft,
    lookup: Value,
    lookup_q: String,
    report_from: String,
    report_to: String,
    payment_month: String,
    payment_status: String,
    purchase: Vec<PurchaseItem>,
    supplier: String,
    purchase_account: String,
    invoice_number: String,
    invoice_date: String,
    scan_invoice: Value,
    scan_products: Value,
    scan_item_index: usize,
}
impl State {
    fn role(&self) -> &str { s(&self.user, "role") }
    fn allows(&self, permission: &str) -> bool {
        items(&self.user["permissions"]).iter().any(|item| item.as_str() == Some(permission))
    }
    fn page_name(&self) -> &str { self.route.split('/').next().unwrap_or("") }
    fn selected(&self) -> &str { self.route.split('/').nth(1).unwrap_or("") }
    fn locked(&self) -> bool { self.user["store_locked"].as_bool().unwrap_or(false) }
    fn required_password(&self) -> bool { self.user["must_change"].as_bool().unwrap_or(false) }
    fn available(&self, route: &str) -> bool {
        if self.role() == "platform" {
            return matches!(route, "platform" | "payment" | "payment-receipts" | "account");
        }
        if self.locked() {
            return route == "account" || (self.role() == "owner" && matches!(route, "subscription" | "subscription-receipts"));
        }
        match route {
            "overview" | "account" | "document" => true,
            "pos" => self.allows("pos"),
            "sales" | "sale-returns" => self.allows("sales"),
            "purchases" | "purchase-returns" | "receive" => self.allows("purchases"),
            "inventory" | "batches" => self.allows("inventory"),
            "finance" | "cash-closings" => self.allows("finance"),
            "customers" | "customer" => self.allows("sales") || self.allows("finance"),
            "quotations" | "quotation" => self.allows("pos") || self.allows("sales"),
            "reports" => ui::extras::report_types(self).next().is_some(),
            "staff" => self.role() == "owner" && self.user["public_demo"] != true,
            "receipt-settings" => self.role() == "owner",
            "subscription" | "subscription-receipts" => self.role() == "owner" && self.user["demo_store"] != true,
            _ => false,
        }
    }
    fn first_route(&self) -> &'static str {
        if self.role() == "platform" { "platform" }
        else if self.locked() && self.role() == "owner" { "subscription" }
        else if self.locked() { "account" }
        else { "overview" }
    }
}
thread_local! {
    static STATE: RefCell<State> = RefCell::new(State { page: 1, ..State::default() });
    static SCAN_CALLBACK: RefCell<Option<Closure<dyn FnMut(String)>>> = RefCell::new(None);
}
fn state<R>(callback: impl FnOnce(&State) -> R) -> R { STATE.with(|value| callback(&value.borrow())) }
fn change<R>(callback: impl FnOnce(&mut State) -> R) -> R { STATE.with(|value| callback(&mut value.borrow_mut())) }
fn window() -> Window { web_sys::window().expect("browser window") }
fn doc() -> Document { window().document().expect("browser document") }
fn element(id: &str) -> Option<Element> { doc().get_element_by_id(id) }
fn dialog() -> Option<HtmlDialogElement> { element("dialog")?.dyn_into().ok() }
fn s<'a>(value: &'a Value, key: &str) -> &'a str { value[key].as_str().unwrap_or_default() }
fn n(value: &Value, key: &str) -> i64 {
    value[key].as_i64().or_else(|| value[key].as_str()?.parse().ok()).unwrap_or(0)
}
fn items(value: &Value) -> &[Value] { value.as_array().map(Vec::as_slice).unwrap_or_default() }
fn rows(value: &Value) -> &[Value] { items(&value["items"]) }
fn esc(value: &str) -> String {
    value.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
        .replace('"', "&quot;").replace('\'', "&#39;")
}
fn val(value: &Value, key: &str) -> String { esc(s(value, key)) }
fn query(value: &str) -> String { js_sys::encode_uri_component(value).as_string().unwrap_or_default() }
fn iso_date(value: &str) -> String { if value.is_empty() { "—".into() } else { esc(&display_date(value)) } }
fn amount(cents: i64) -> String { format!("{}{}.{:02}", if cents < 0 { "-" } else { "" }, cents.unsigned_abs() / 100, cents.unsigned_abs() % 100) }
fn money(cents: i64) -> String {
    let raw = amount(cents.abs());
    let length = raw.len() - 3;
    let mut grouped = String::with_capacity(raw.len() + 8);
    for (index, symbol) in raw.chars().enumerate() {
        if index > 0 && index < length && (length - index) % 3 == 0 { grouped.push(','); }
        grouped.push(symbol);
    }
    format!("{}PKR {}", if cents < 0 { "−" } else { "" }, grouped)
}
fn checked(value: bool) -> &'static str { if value { " checked" } else { "" } }
fn disabled(value: bool) -> &'static str { if value { " disabled" } else { "" } }

struct ApiError { status: i64, message: String }
async fn api(method: &str, path: &str, body: Value) -> Result<Value, ApiError> {
    let response = JsFuture::from(request(method, path, &body.to_string())).await
        .ok().and_then(|value| value.as_string())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok()).unwrap_or_default();
    let status = n(&response, "status");
    if (200..300).contains(&status) { Ok(response["body"].clone()) }
    else {
        let message = s(&response["body"], "error");
        Err(ApiError { status, message: if message.is_empty() { "Store Core could not reach the server.".into() } else { message.into() } })
    }
}
fn switch_session(user: Value, route: &str) {
    close_dialog();
    change(|state| {
        let generation = state.generation.wrapping_add(1);
        *state = State { user, page: 1, generation, ..State::default() };
    });
    go(route);
}
fn clear_session() {
    close_dialog();
    change(|state| {
        let generation = state.generation.wrapping_add(1);
        *state = State { page: 1, generation, ..State::default() };
    });
    render();
}
fn failed(error: ApiError) {
    if error.status == 401 && state(|state| !state.user.is_null()) { clear_session(); }
    tell(&error.message, true);
}
fn get_route() -> String {
    window().location().hash().unwrap_or_default().trim_start_matches("#/").to_owned()
}
fn go(route: &str) {
    if get_route() == route {
        navigate();
    } else {
        let _ = window().location().set_hash(&format!("/{}", route));
    }
}
fn render() {
    if let Some(app) = element("app") {
        render_markup(&app, &state(ui::render));
    }
}
fn close_dialog() { if let Some(dialog) = dialog() { dialog.close(); } }
fn show_dialog(title: &str, body: &str) {
    if let Some(dialog) = dialog() {
        render_markup(dialog.as_ref(), &format!(r#"<div class="dialog-head"><h2 id="dialog-title">{}</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">×</button></div>{}"#, esc(title), body));
        if !dialog.open() { let _ = dialog.show_modal(); }
    }
}
fn navigate() {
    if state(|state| state.user.is_null() || state.required_password()) { render(); return; }
    let asked = get_route();
    let route = state(|state| {
        if asked == "reports" {
            if let Some((key, _, _, _)) = ui::extras::report_types(state).next() {
                if state.available("reports") { return format!("reports/{}", key); }
            }
        }
        if state.available(asked.split('/').next().unwrap_or("")) { asked.clone() }
        else { state.first_route().to_owned() }
    });
    if asked != route {
        let _ = window().history().and_then(|history| history.replace_state_with_url(&JsValue::NULL, "", Some(&format!("#/{}", route))));
    }
    close_dialog();
    change(|state| {
        if state.route != route {
            state.route = route;
            state.query.clear();
            state.report_from.clear();
            state.report_to.clear();
            state.payment_month.clear();
            state.payment_status.clear();
            state.search_generation = state.search_generation.wrapping_add(1);
            state.lookup_generation = state.lookup_generation.wrapping_add(1);
            state.batch_request = state.batch_request.wrapping_add(1);
            state.page = 1;
            state.data = Value::Null;
            state.accounts = Value::Null;
        }
    });
    window().scroll_to_with_x_and_y(0.0, 0.0);
    reload();
}

async fn load_route(route: &str, selected: &str, q: &str, page: i64, dates: (&str, &str), payment: (&str, &str)) -> Result<(Value, Option<Value>), ApiError> {
    let search = format!("page={}&q={}", page, query(q));
    let (path, accounts) = match route {
        "overview" => ("/api/overview".into(), false),
        "pos" | "receive" => (format!("/api/products?{}", search), true),
        "inventory" => (format!("/api/products?all=1&{}", search), false),
        "batches" => (format!("/api/batches?{}&product={}", search, query(selected)), false),
        "sales" => (format!("/api/documents?kind=sale&{}", search), false),
        "sale-returns" => (format!("/api/documents?kind=sale_return&{}", search), false),
        "purchases" => (format!("/api/documents?kind=purchase&{}", search), false),
        "purchase-returns" => (format!("/api/documents?kind=purchase_return&{}", search), false),
        "document" => (format!("/api/documents/{}", query(selected)), false),
        "finance" => (format!("/api/ledger?page={}", page), true),
        "cash-closings" => (format!("/api/cash-closings?page={}", page), true),
        "customers" => (format!("/api/customers?{}&debt={}", search, i64::from(selected == "debt")), false),
        "customer" => (format!("/api/customers/{}?page={}", query(selected), page), true),
        "quotations" => (format!("/api/quotations?{}", search), false),
        "quotation" => (format!("/api/quotations/{}", query(selected)), false),
        "reports" => (format!("/api/reports/{}?{}&from={}&to={}", query(selected), search, query(dates.0), query(dates.1)), false),
        "receipt-settings" => ("/api/receipt-settings".into(), false),
        "platform" => (format!("/api/platform/stores?page={}", page), false),
        "payment" => ("/api/platform/payment".into(), false),
        "staff" => (format!("/api/staff?page={}", page), false),
        "subscription" => ("/api/subscription".into(), false),
        "subscription-receipts" => (format!("/api/subscription/receipts?page={}", page), false),
        "payment-receipts" => (format!("/api/platform/payment-receipts?page={}&month={}&status={}", page, query(payment.0), query(payment.1)), false),
        _ => return Ok((Value::Null, None)),
    };
    let data = api("GET", &path, Value::Null).await?;
    let accounts = if accounts && (route != "customer" || state(|state| state.allows("finance"))) { Some(api("GET", "/api/accounts", Value::Null).await?) } else { None };
    Ok((data, accounts))
}

fn reload() {
    let (generation, route, selected, search, page, from, to, month, status) = change(|state| {
        state.loading = true;
        state.problem.clear();
        state.generation = state.generation.wrapping_add(1);
        (state.generation, state.page_name().to_owned(), state.selected().to_owned(), state.query.clone(), state.page, state.report_from.clone(), state.report_to.clone(), state.payment_month.clone(), state.payment_status.clone())
    });
    render();
    spawn_local(async move {
        let result = load_route(&route, &selected, &search, page, (&from, &to), (&month, &status)).await;
        if !state(|state| state.generation == generation) { return; }
        match result {
            Ok((data, accounts)) => change(|state| {
                state.loading = false;
                state.data = data;
                if let Some(accounts) = accounts { state.accounts = accounts; }
            }),
            Err(error) if error.status == 401 => { clear_session(); return; }
            Err(error) if error.status == 423 => {
                change(|state| state.loading = false);
                sync_session().await;
                return;
            }
            Err(error) => change(|state| {
                state.loading = false;
                state.problem = error.message;
            }),
        }
        render();
    });
}

async fn sync_session() {
    match api("GET", "/api/session", Value::Null).await {
        Ok(user) => {
            change(|state| { state.user = user; state.inline_error.clear(); });
            navigate();
        }
        Err(error) if error.status == 401 => clear_session(),
        Err(error) => {
            change(|state| { state.problem = error.message.clone(); });
            render();
            tell(&error.message, true);
        }
    }
}

fn event_target(event: &Event) -> Option<Element> { event.target()?.dyn_into().ok() }
fn get_field(form: &HtmlFormElement, key: &str) -> Option<HtmlInputElement> { form.elements().named_item(key)?.dyn_into().ok() }
fn extract(form: &HtmlFormElement) -> Value {
    let Ok(data) = web_sys::FormData::new_with_form(form) else { return json!({}); };
    let Some(iterator) = js_sys::try_iter(&data).ok().flatten() else { return json!({}); };
    let mut object = serde_json::Map::new();
    for entry in iterator.flatten() {
        let pair = Array::from(&entry);
        if let (Some(name), Some(value)) = (pair.get(0).as_string(), pair.get(1).as_string()) {
            object.insert(name, Value::String(value));
        }
    }
    Value::Object(object)
}
fn focus(id: &str) {
    if let Some(element) = element(id).and_then(|item| item.dyn_into::<HtmlElement>().ok()) { let _ = element.focus(); }
}

#[wasm_bindgen]
pub fn run() -> Result<(), JsValue> {
    let click = Closure::<dyn FnMut(Event)>::new(actions::click);
    doc().add_event_listener_with_callback("click", click.as_ref().unchecked_ref())?;
    click.forget();
    let submit = Closure::<dyn FnMut(Event)>::new(actions::submit);
    doc().add_event_listener_with_callback("submit", submit.as_ref().unchecked_ref())?;
    submit.forget();
    let input = Closure::<dyn FnMut(Event)>::new(actions::input);
    doc().add_event_listener_with_callback("input", input.as_ref().unchecked_ref())?;
    doc().add_event_listener_with_callback("change", input.as_ref().unchecked_ref())?;
    input.forget();
    let route = Closure::<dyn FnMut(Event)>::new(|_| navigate());
    window().add_event_listener_with_callback("hashchange", route.as_ref().unchecked_ref())?;
    route.forget();
    spawn_local(async {
        if let Ok(user) = api("GET", "/api/session", Value::Null).await {
            change(|state| state.user = user);
            navigate();
        } else { render(); }
    });
    Ok(())
}
