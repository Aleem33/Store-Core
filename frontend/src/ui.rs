mod modules;
pub(crate) mod extras;
pub(crate) mod payments;
pub(crate) use modules::{cart_button_label, cart_line_amount, cart_summary, cart_total, dialog_content, form, purchase_item_fields};

use super::*;

pub(crate) const NAV: &[(&str, &str, &str)] = &[
    ("overview", "Overview", "⌂"), ("pos", "Point of sale", "▦"),
    ("sales", "Sale history", "↗"), ("sale-returns", "Sale returns", "↩"),
    ("purchases", "Purchases", "↓"), ("purchase-returns", "Purchase returns", "↪"),
    ("inventory", "Inventory", "▤"), ("batches", "Batches", "▧"),
    ("finance", "Finance", "◈"), ("cash-closings", "Cash closing", "◇"),
    ("customers", "Customers", "◎"), ("quotations", "Quotations", "▤"),
    ("reports", "Reports", "▥"), ("receipt-settings", "Receipt settings", "▧"), ("staff", "Staff", "◎"),
    ("subscription", "Subscription", "◇"), ("platform", "Stores", "▦"),
    ("payment", "Payment details", "◈"), ("payment-receipts", "Payment receipts", "▤"),
    ("subscription-receipts", "Payment receipts", "▤"), ("account", "My account", "○")
];

pub(crate) fn brand() -> &'static str {
    r#"<div class="brand"><span class="brandmark" aria-hidden="true">S</span><span>Store<span class="brand-accent">Core</span></span></div>"#
}
pub(crate) fn label_for(route: &str) -> &str {
    NAV.iter().find(|item| item.0 == route).map(|item| item.1).unwrap_or(route)
}
pub(crate) fn link(route: &str, active: &str) -> String {
    let Some((_, label, icon)) = NAV.iter().find(|item| item.0 == route) else { return String::new(); };
    format!(r##"<a href="#/{}"{}><span class="nav-icon" aria-hidden="true">{}</span><span>{}</span></a>"##,
        route, if route == active { r#" aria-current="page""# } else { "" }, icon, label)
}
pub(crate) fn button(label: &str, action: &str, value: &str, class: &str) -> String {
    format!(r#"<button type="button" class="{}" data-act="{}" data-value="{}">{}</button>"#, class, action, esc(value), esc(label))
}
pub(crate) fn route_button(label: &str, route: &str, class: &str) -> String {
    format!(r##"<a class="{}" href="#/{}">{}</a>"##, class, esc(route), esc(label))
}
pub(crate) fn empty(title: &str, hint: &str) -> String {
    format!(r#"<div class="empty"><span class="empty-icon" aria-hidden="true">▧</span><h3>{}</h3><p>{}</p></div>"#, esc(title), esc(hint))
}
pub(crate) fn badge(label: &str, class: &str) -> String { format!(r#"<span class="badge {}">{}</span>"#, class, esc(label)) }
pub(crate) fn block(title: &str, info: &str, body: &str) -> String {
    format!(r#"<section class="panel"><div class="panel-head"><div><h2>{}</h2>{}</div></div>{}</section>"#,
        esc(title), if info.is_empty() { String::new() } else { format!("<p>{}</p>", esc(info)) }, body)
}
pub(crate) fn field(label: &str, name: &str, kind: &str, value: &str, attributes: &str) -> String {
    format!(r#"<label class="field"><span>{}</span><input name="{}" type="{}" value="{}" {}></label>"#, esc(label), name, kind, esc(value), attributes)
}
pub(crate) fn select(label: &str, name: &str, options: &str, required: bool) -> String {
    format!(r#"<label class="field"><span>{}</span><select name="{}" aria-label="{}" {}>{}</select></label>"#, esc(label), name, esc(label), if required { "required" } else { "" }, options)
}
pub(crate) fn option(value: &str, label: &str, current: &str) -> String {
    format!(r#"<option value="{}"{}>{}</option>"#, esc(value), if value == current { " selected" } else { "" }, esc(label))
}
pub(crate) fn account_options(accounts: &Value, current: &str, prefix: &str) -> String {
    let mut result = if prefix.is_empty() { String::new() } else { option("", prefix, current) };
    for account in items(accounts) { result.push_str(&option(s(account, "id"), s(account, "name"), current)); }
    result
}
pub(crate) fn action_label(verb: &str, busy: bool) -> String {
    format!(r#"<button class="btn primary" type="submit"{}>{}</button>"#, disabled(busy), if busy { "Saving…" } else { verb })
}
pub(crate) fn search(state: &State, placeholder: &str, is_pos: bool) -> String {
    format!(r#"<form class="search" data-form="search" role="search"><input id="catalog-search" data-live-search="page" type="search" name="q" aria-label="{}" value="{}" placeholder="{}" maxlength="100">{}</form>"#,
        esc(placeholder), esc(&state.query), esc(placeholder),
        if is_pos { button("Scan barcode", "scan-pos", "", "btn scan-btn") } else { String::new() })
}
pub(crate) fn pager(state: &State) -> String { pager_data(&state.data) }
pub(crate) fn pager_data(data: &Value) -> String {
    let current = n(data, "page");
    if current <= 1 && data["more"] != true { return String::new(); }
    format!(r#"<div class="pager"><button type="button" class="btn small" data-act="page" data-value="{}"{}>Previous</button><span>Page {}</span><button type="button" class="btn small" data-act="page" data-value="{}"{}>Next</button></div>"#,
        current - 1, disabled(current <= 1), current, current + 1, disabled(data["more"] != true))
}
const LANGUAGE_TOGGLE: &str = r#"<button type="button" class="btn small language-toggle" data-language-toggle aria-label="Change language"><span lang="ur" translate="no">اردو</span><span lang="en" translate="no">English</span></button>"#;

fn login(state: &State) -> String {
    let error = if state.inline_error.is_empty() { String::new() } else { format!(r#"<p class="notice danger" role="alert">{}</p>"#, esc(&state.inline_error)) };
    format!(r#"<div class="auth"><div class="auth-feature"><div class="auth-wordmark">{}</div>
      <div class="auth-copy"><span class="eyebrow">RETAIL OPERATIONS</span><h1>Run your store<br>from one place.</h1><p>Checkout, stock and finances in one workspace.</p></div>
      <div class="motif" aria-hidden="true"><div class="motif-grid"></div><div class="motif-card"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><div class="motif-tag">▦</div></div>
      </div><div class="auth-form-area"><div class="auth-mobile-brand">{}</div><div class="auth-card"><div class="language-row"><span class="eyebrow">STORE CORE</span>{}</div>
      <h2>Sign in</h2><p>Enter your account details to open your workspace.</p>{}
      <form data-form="login" class="stack">
        {}{}
        {}
      </form><button type="button" class="btn auth-demo" data-act="try-demo"{}>{}</button></div><footer>Store Core</footer></div></div>"#, brand(), brand(), LANGUAGE_TOGGLE, error,
        field("Email address", "email", "email", "", r#"required maxlength="254" autocomplete="username" placeholder="you@example.com""#),
        field("Password", "password", "password", "", r#"required minlength="6" maxlength="128" autocomplete="current-password" placeholder="Enter your password""#),
        action_label("Sign in", state.busy), disabled(state.busy), "Try Demo")
}
fn forced_password(state: &State) -> String {
    format!(r#"<div class="password-page"><div class="panel"><div class="language-row">{}{}</div>
      <h1>Change your password</h1><p>Set a new password to finish signing in.</p>{}
      <form class="stack" data-form="password">{}{}</form>
      {}</div></div>"#, brand(), LANGUAGE_TOGGLE,
        if state.inline_error.is_empty() { String::new() } else { format!(r#"<p class="notice danger" role="alert">{}</p>"#, esc(&state.inline_error)) },
        password_fields(), action_label("Save password", state.busy), button("Sign out", "logout", "", "btn quiet"))
}
pub(crate) fn password_fields() -> String {
    field("Current password", "current_password", "password", "", r#"required minlength="6" maxlength="128" autocomplete="current-password""#)
        + &field("New password", "new_password", "password", "", r#"required minlength="6" maxlength="128" autocomplete="new-password""#)
        + &field("Confirm new password", "confirm_password", "password", "", r#"required minlength="6" maxlength="128" autocomplete="new-password""#)
}
fn role_label(role: &str) -> &str {
    match role { "platform" => "Platform administration", "owner" => "Store owner", _ => "Staff workspace" }
}
fn store_display(state: &State, platform: &str) -> String {
    if state.role() == "platform" { return platform.into(); }
    let name = val(&state.user, "store_name");
    if state.user["demo_store"] == true { name }
    else { format!(r#"<bdi data-literal>{}</bdi>"#, name) }
}
fn sidebar(state: &State) -> String {
    let who = store_display(state, "Platform admin");
    let mut sections = String::new();
    for (label, routes) in [
        ("WORKSPACE", &["overview", "pos", "sales", "sale-returns", "purchases", "purchase-returns", "quotations"][..]),
        ("MANAGEMENT", &["inventory", "batches", "customers", "finance", "cash-closings", "reports", "staff", "subscription", "subscription-receipts", "platform", "payment", "payment-receipts"][..]),
        ("ACCOUNT", &["account", "receipt-settings"][..]),
    ] {
        let links = routes.iter().filter(|route| state.available(route)).map(|route| link(route, state.page_name())).collect::<String>();
        if !links.is_empty() { sections += &format!(r#"<div class="nav-group"><p>{}</p>{}</div>"#, label, links); }
    }
    format!(r#"<aside class="sidebar">{}
      <div class="store-tile"><span aria-hidden="true">▦</span><div><strong>{}</strong><small>{}</small></div></div>
      <nav aria-label="Main navigation">{}</nav>
      <div class="side-footer"><span class="avatar" aria-hidden="true">{}</span><div data-literal><strong>{}</strong><small>{}</small></div></div>
      </aside>"#, brand(), who, role_label(state.role()), sections, avatar(state), val(&state.user, "name"), val(&state.user, "email"))
}
fn avatar(state: &State) -> String {
    esc(&s(&state.user, "name").split_whitespace().filter_map(|part| part.chars().next()).take(2).collect::<String>().to_uppercase())
}
fn mobile_nav(state: &State) -> String {
    let routes = if state.role() == "platform" { &["platform", "payment", "account"][..] } else { &["overview", "pos", "inventory", "finance"][..] };
    let links = routes.iter().filter(|route| state.available(route)).map(|route| link(route, state.page_name())).collect::<String>();
    format!(r#"<nav class="bottom-nav" aria-label="Mobile navigation">{}<button data-act="menu" type="button"><span class="nav-icon" aria-hidden="true">⋯</span><span>More</span></button></nav>"#, links)
}
pub(crate) fn menu(state: &State) -> String {
    let links = NAV.iter().filter(|item| state.available(item.0)).map(|item| link(item.0, state.page_name())).collect::<String>();
    format!(r#"<nav class="dialog-nav" aria-label="All modules">{}</nav>{}"#, links, button("Sign out", "logout", "", "btn quiet"))
}
fn page_title(state: &State) -> (&str, &str, String) {
    match state.page_name() {
        "overview" => ("Overview", "Keep track of sales, stock and balances.", if state.available("pos") { route_button("Open POS", "pos", "btn primary") } else { String::new() }),
        "pos" if state.selected() == "quote" => ("New quotation", "Add products and review the quoted prices.", route_button("Back to POS", "pos", "btn")),
        "pos" => ("Point of sale", "Find products, scan barcodes and check out.", route_button("New quotation", "pos/quote", "btn")),
        "inventory" => ("Inventory", "Manage your product catalog and track sellable stock.", button("Add product", "new-product", "", "btn primary")),
        "batches" => ("Batches", "Check lot numbers, expiry dates and stock levels.", if state.selected().is_empty() { String::new() } else { route_button("All batches", "batches", "btn") }),
        "sales" => ("Sale history", "Find receipts and start a return from the original sale.", String::new()),
        "sale-returns" => ("Sale returns", "Review refunds linked to their original sales.", route_button("Find a sale", "sales", "btn")),
        "purchases" => ("Purchases", "Review supplier bills and outstanding payments.", button("Scan Purchase Invoice", "scan-purchase", "", "btn") + &route_button("Record purchase", "receive", "btn primary")),
        "purchase-returns" => ("Purchase returns", "Review stock returned to suppliers.", route_button("Find a purchase", "purchases", "btn")),
        "receive" => ("Record purchase", "Receive products and create their stock batches.", button("Scan Purchase Invoice", "scan-purchase", "", "btn") + &route_button("Purchase history", "purchases", "btn")),
        "document" => ("Document details", "Review line items and amounts.", String::new()),
        "customers" => ("Customers", "Manage customer records and balances.", button("Add customer", "new-customer", "", "btn primary")),
        "customer" => ("Customer details", "Review the account and collect outstanding balances.", route_button("All customers", "customers", "btn")),
        "cash-closings" => ("Cash closing", "Record counted cash by cash account and business date.", route_button("Finance", "finance", "btn")),
        "quotations" => ("Quotations", "Create and print price quotations.", if state.allows("pos") { route_button("New quotation", "pos/quote", "btn primary") } else { String::new() }),
        "quotation" => ("Quotation details", "Review and print the quoted prices.", route_button("Quotations", "quotations", "btn")),
        "reports" => ("Reports", "Run a report, download a PDF, or print it.", String::new()),
        "receipt-settings" => ("Receipt settings", "Set the header and footers for your store’s receipts.", String::new()),
        "finance" => ("Finance", "Manage cash, bank accounts, transfers and expenses.", button("Record entry", "ledger", "", "btn primary")),
        "staff" => ("Staff", "Set access for the people who work in your store.", button("Add staff", "new-staff", "", "btn primary")),
        "subscription" => ("Subscription", "View your renewal date and payment details.", String::new()),
        "platform" => ("Stores", "Register store owners and manage their subscriptions.", button("Register store", "new-store", "", "btn primary")),
        "payment" => ("Payment details", "Set the bank details store owners see when they renew.", String::new()),
        "payment-receipts" => ("Payment receipts", "Review subscription payments by store and billing month.", String::new()),
        "subscription-receipts" => ("Your payment receipts", "Submit your bank receipt and track its review.", route_button("Bank details", "subscription", "btn")),
        _ => ("My account", "Manage your password and sign-in session.", String::new()),
    }
}
pub(crate) fn render(state: &State) -> String {
    if state.user.is_null() { return login(state); }
    if state.required_password() { return forced_password(state); }
    let (title, summary, actions) = page_title(state);
    let notice = if state.user["demo_store"] == true {
        let (label, action) = if state.user["public_demo"] == true { ("Exit demo", "logout") } else { ("Return to platform", "return-platform") };
        format!(r#"<div class="notice success checkout-notice"><strong>Demo Super Mart</strong>{}</div>"#, button(label, action, "", "btn small"))
    } else if state.locked() {
        r#"<div class="notice danger" role="status">This store’s subscription is inactive. Contact your administrator to restore access.</div>"#.into()
    } else { String::new() };
    let body = if !state.problem.is_empty() {
        format!(r#"<section class="panel"><p class="notice danger" role="alert">{}</p>{}</section>"#, esc(&state.problem), button("Try again", "retry", "", "btn"))
    } else if state.loading && state.data.is_null() {
        r#"<div class="panel load" aria-busy="true">Loading…</div>"#.into()
    } else { modules::view(state) };
    let store = store_display(state, "Platform administration");
    format!(r#"<div class="workspace">{}
      <div class="shell"><header class="topbar"><div class="mobile-mark">{}</div><div class="crumb">{}</div><div class="top-meta"><span>{}</span>{}{}<span class="avatar" aria-hidden="true">{}</span></div></header>
      <div class="content"><div class="page-head"><div><h1>{}</h1><p>{}</p></div><div class="page-actions">{}</div></div>{}{}</div></div>{}</div>"#,
      sidebar(state), brand(), store, iso_date(s(&state.user, "today")), route_button("My account", "account", "top-account"), LANGUAGE_TOGGLE,
      avatar(state), title, summary, actions, notice, body, mobile_nav(state))
}
fn stat(title: &str, number: &str, caption: &str, icon: &str) -> String {
    format!(r#"<article class="stat"><div><span class="stat-icon" aria-hidden="true">{}</span><span>{}</span></div><strong>{}</strong><small>{}</small></article>"#, icon, title, number, caption)
}
pub(crate) fn overview(state: &State) -> String {
    let mut stats = String::new();
    if let Some(sales) = state.data["sales"].as_object() {
        let amount = sales.get("net_cents").and_then(Value::as_i64).unwrap_or(0);
        stats += &stat("Net sales today", &money(amount), "Sales after refunds", "↗");
        stats += &stat("Sales today", &n(&state.data["sales"], "sales_count").to_string(), "Completed receipts", "▦");
    }
    if state.data["balances"].is_array() {
        for (kind, title, icon) in [("cash", "Cash in hand", "◈"), ("bank", "Bank balance", "▤")] {
            let amount = items(&state.data["balances"]).iter().find(|row| s(row, "kind") == kind).map(|row| n(row, "balance_cents")).unwrap_or(0);
            stats += &stat(title, &money(amount), "Across your accounts", icon);
        }
        stats += &stat("Supplier balances", &money(n(&state.data, "payables")), "Outstanding purchases", "↓");
    }
    let trend = items(&state.data["trend"]);
    let mut cards = String::new();
    if !trend.is_empty() {
        let max = trend.iter().map(|day| n(day, "net_cents").unsigned_abs()).max().unwrap_or(1).max(1);
        let bars = trend.iter().map(|day| {
            let total = n(day, "net_cents");
            let level = (total.unsigned_abs() * 10).div_ceil(max).min(10);
            let date = s(day, "date");
            let shown = iso_date(date);
            format!(r#"<div class="day" aria-label="{} {}"><div class="bar-space"><span class="bar level-{} {}" title="{}"></span></div><span>{}</span></div>"#,
                shown, money(total), level, if total < 0 { "negative" } else { "" }, money(total), esc(date.get(8..).unwrap_or(date)))
        }).collect::<String>();
        cards += &block("Sales over the last 7 days", "Net sales by day", &format!(r#"<div class="chart">{}</div>"#, bars));
    }
    if state.data["low"].is_array() {
        let mut stock = String::new();
        for row in items(&state.data["low"]) {
            stock += &format!(r##"<a class="item-row" href="#/batches/{}"><strong>{}</strong>{}</a>"##, val(row, "id"), val(row, "name"), badge(&format!("{} left", n(row, "stock")), "warn"));
        }
        if stock.is_empty() { stock = empty("Stock levels are clear", "Products at their reorder threshold appear here."); }
        cards += &block("Low stock", "", &stock);
        let mut expiry = String::new();
        for row in items(&state.data["expiring"]) {
            expiry += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>Batch {} · {} units</small></div>{}</div>"#,
                val(row, "name"), val(row, "lot"), n(row, "available"), badge(&display_date(s(row, "expiry")), "warn"));
        }
        if expiry.is_empty() { expiry = empty("No upcoming expiries", "Batches expiring within 30 days appear here."); }
        cards += &block("Batch expiries", "", &expiry);
    }
    if stats.is_empty() && cards.is_empty() {
        return block("Store workspace", "", &empty("You’re signed in", "Use the navigation to open the modules available to your account."));
    }
    format!(r#"<div class="stat-grid">{}</div><div class="overview-grid">{}</div>"#, stats, cards)
}
