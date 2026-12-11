use super::*;

const REPORT_TYPES: &[(&str, &str, &[&str], bool)] = &[
    ("sales", "Sales", &["sales", "finance"], true),
    ("purchases", "Purchases", &["purchases"], true),
    ("inventory", "Inventory and batches", &["inventory"], false),
    ("ledger", "Finance activity", &["finance"], true),
    ("debt", "Customer debt", &["sales", "finance"], false),
    ("closings", "Daily cash closings", &["finance"], true),
    ("quotations", "Quotations", &["pos", "sales"], true),
];

pub(crate) fn report_types(state: &State) -> impl Iterator<Item = &'static (&'static str, &'static str, &'static [&'static str], bool)> + '_ {
    REPORT_TYPES.iter().filter(|item| item.2.iter().any(|permission| state.allows(permission)))
}

pub(crate) fn print_menu(kind: &str, id: &str, params: &str, show_download: bool) -> String {
    let base = format!("/api/print/{}/{}?{}", kind, query(id), params);
    let default = format!(r#"<a href="{}" target="_blank" rel="noopener">Default paper</a>"#, esc(&base));
    let links = [("a4", "A4 paper"), ("thermal80", "Thermal 80 mm"), ("thermal58", "Thermal 58 mm")].into_iter()
        .map(|(paper, label)| format!(r#"<a href="{}paper={}" target="_blank" rel="noopener">{}</a>"#, esc(&base), paper, label)).collect::<String>();
    let download = if show_download { format!(r#"<a href="{}download=pdf" download>Download A4 PDF</a>"#, esc(&base)) } else { String::new() };
    format!(r#"<details class="print-menu"><summary class="btn small">Print</summary><div popover="manual">{}{}{}</div></details>"#, default, links, download)
}
pub(crate) fn receipt_settings(state: &State) -> String {
    let row = &state.data;
    let mut fields = format!(r#"{}{}<label class="field"><span>Store address</span><textarea name="address" maxlength="500" rows="3">{}</textarea></label><fieldset><legend>Receipt footers</legend><div class="stack">{}{}{}</div></fieldset><p class="receipt-preview">Powered by AleemCore<br><a class="text-link" href="https://aleemcore.com">aleemcore.com</a></p>"#,
        field("Printed store name", "name", "text", s(row, "name"), r#"required maxlength="150""#),
        field("Store phone number", "phone", "tel", s(row, "phone"), r#"maxlength="80""#), val(row, "address"),
        field("Footer 1", "footer_1", "text", s(row, "footer_1"), r#"maxlength="200""#),
        field("Footer 2", "footer_2", "text", s(row, "footer_2"), r#"maxlength="200""#),
        field("Footer 3", "footer_3", "text", s(row, "footer_3"), r#"maxlength="200""#));
    let paper = s(row, "paper");
    let choices = option("a4", "A4 paper", paper) + &option("thermal58", "Thermal 58 mm", paper) + &option("thermal80", "Thermal 80 mm", paper);
    fields = format!(r#"<fieldset><legend>Printing</legend><div class="stack">{}<label class="check"><input type="checkbox" name="auto_print" value="1"{}><span>Automatically print completed sales</span></label></div></fieldset>{}"#,
        select("Default paper size", "paper", &choices, true), checked(row["auto_print"] == true), fields);
    block("Printed receipt details", "These details appear on receipts, quotations and reports.", &form("receipt-settings", "", &fields, "Save receipt settings"))
}
fn row(title: &str, detail: &str, actions: &str) -> String {
    format!(r#"<div class="item-row"><div><strong data-literal>{}</strong><small>{}</small></div><div class="row-actions">{}</div></div>"#, esc(title), esc(detail), actions)
}
pub(crate) fn customer_fields(customer: &Value) -> String {
    format!(r#"{}<div class="form-grid">{}{}</div><label class="field"><span>Address</span><textarea name="address" maxlength="500" rows="2">{}</textarea></label><label class="field"><span>Internal note</span><textarea name="note" maxlength="500" rows="2">{}</textarea></label>"#,
        field("Customer name", "name", "text", s(customer, "name"), r#"required maxlength="150""#),
        field("Phone", "phone", "tel", s(customer, "phone"), r#"maxlength="80""#),
        field("Email", "email", "email", s(customer, "email"), r#"maxlength="254""#), val(customer, "address"), val(customer, "note"))
}
pub(crate) fn customers(state: &State) -> String {
    let mut list = String::new();
    for customer in rows(&state.data) {
        let due = n(customer, "debt_cents");
        let contact = [s(customer, "phone"), s(customer, "email")].into_iter().filter(|item| !item.is_empty()).collect::<Vec<_>>().join(" · ");
        list += &row(s(customer, "name"), &contact, &(badge(&format!("{} due", money(due)), if due > 0 { "warn" } else { "neutral" })
            + &route_button("Open", &format!("customer/{}", s(customer, "id")), "btn small")));
    }
    if list.is_empty() { list = empty("No matching customers", "Add a customer or change the search."); }
    let filter = format!(r#"<div class="small-actions">{}{}</div>"#, route_button("All customers", "customers", "btn small"), route_button("Outstanding debt", "customers/debt", "btn small"));
    block("Customer directory", "", &(filter + &search(state, "Name, phone or email", false) + &format!(r#"<div class="rows">{}</div>"#, list) + &pager(state)))
}
fn has_contact(value: &Value) -> Vec<&str> {
    ["phone", "email", "address", "note"].into_iter().map(|key| s(value, key)).filter(|field| !field.is_empty()).collect()
}
pub(crate) fn customer(state: &State) -> String {
    let customer = &state.data;
    let id = s(customer, "id");
    let mut actions = button("Edit customer", "edit-customer", id, "btn");
    let amount = n(customer, "debt_cents");
    if amount > 0 && state.allows("finance") {
        actions += &button("Record debt payment", "collect-debt", id, "btn primary");
    }
    actions += &print_menu("customer", id, "", true);
    let profile = block(s(customer, "name"), &has_contact(customer).join(" · "), &format!(r#"<div class="total"><span>Outstanding balance</span><strong>{}</strong></div><div class="row-actions">{}</div>"#, money(amount), actions));
    let mut invoices = String::new();
    for item in items(&customer["invoices"]) {
        let end = badge(&money(n(item, "outstanding_cents")), "warn");
        let end = if state.allows("sales") { end + &route_button("Open sale", &format!("document/{}", s(item, "id")), "btn small") } else { end };
        invoices += &row(s(item, "reference"), s(item, "created_at").get(..10).unwrap_or(""), &end);
    }
    if invoices.is_empty() { invoices = empty("No outstanding sales", "Credit sales with a balance appear here."); }
    let mut payments = String::new();
    for item in rows(&customer["payments"]) {
        payments += &row(s(item, "reference"), s(item, "account_name"), &(badge(&money(n(item, "amount_cents")), "good") + &print_menu("customer-payment", s(item, "id"), "", false)));
    }
    if payments.is_empty() { payments = empty("No debt payments", "Payments collected from this customer appear here."); }
    let payment_data = &customer["payments"];
    profile + &block("Outstanding sales", "", &invoices) + &block("Debt payments", "", &(payments + &pager_data(payment_data)))
}
pub(crate) fn customer_picker(search: &str, data: &Value) -> String {
    let mut results = String::new();
    for customer in rows(data) {
        results += &row(s(customer, "name"), s(customer, "phone"), &button("Select", "choose-customer", s(customer, "id"), "btn small"));
    }
    if results.is_empty() { results = empty("No matching customers", "Search by name or phone, or create a customer."); }
    let current = n(data, "page");
    let mut controls = button("New customer", "pos-customer", "", "btn");
    if current > 1 { controls += &button("Previous", "lookup-page", &(current - 1).to_string(), "btn small"); }
    if data["more"] == true { controls += &button("Next", "lookup-page", &(current + 1).to_string(), "btn small"); }
    format!(r#"<form class="search" data-form="customer-lookup"><input id="customer-search" data-live-search="customer" type="search" name="q" aria-label="Find customer by name or phone" placeholder="Search name or phone" maxlength="100" value="{}"></form>{}<div class="row-actions">{}</div>"#,
        esc(search), results, controls)
}
pub(crate) fn collect_form(state: &State, customer: &str) -> String {
    let amount_due = amount(n(&state.data, "debt_cents"));
    let accounts = account_options(&state.accounts, "", "Choose an account");
    let fields = select("Payment account", "account_id", &accounts, true)
        + &field("Amount received (PKR)", "amount", "number", &amount_due, r#"step="0.01" min="0.01" inputmode="decimal" required"#)
        + &field("Note", "note", "text", "", r#"maxlength="200""#);
    form("collect-debt", customer, &fields, "Record payment")
}
pub(crate) fn closings(state: &State) -> String {
    let cash_accounts = Value::Array(items(&state.accounts).iter().filter(|row| s(row, "kind") == "cash").cloned().collect());
    let mut fields = select("Cash account", "account_id", &account_options(&cash_accounts, "", "Choose cash account"), true);
    fields += &field("Business date", "business_date", "date", s(&state.user, "today"), "required");
    fields += &field("Counted cash (PKR)", "counted", "number", "", r#"required min="0" step="0.01" inputmode="decimal""#);
    fields += &field("Note", "note", "text", "", r#"maxlength="200""#);
    let mut list = String::new();
    for close in rows(&state.data) {
        let counted = n(close, "counted_cents");
        let expected = n(close, "expected_cents");
        let end = badge(&format!("{} variance", money(counted - expected)), if counted == expected { "good" } else { "warn" });
        list += &row(s(close, "account_name"), &format!("{} · Expected {} · Counted {}", s(close, "business_date"), money(expected), money(counted)),
            &(end + &print_menu("cash-closing", s(close, "id"), "", false)));
    }
    if list.is_empty() { list = empty("No closings recorded", "Record a count to reconcile a day’s cash."); }
    block("Close a cash account", "Compare the counted cash with the ledger balance for that business date.", &form("close-cash", "", &fields, "Record cash closing"))
        + &block("Closing history", "", &(list + &pager(state)))
}
pub(crate) fn quotations(state: &State) -> String {
    let mut list = String::new();
    for quote in rows(&state.data) {
        let id = s(quote, "id");
        let due = s(quote, "valid_until");
        let detail = if due.is_empty() { s(quote, "contact").to_owned() } else { format!("{} · Valid until {}", s(quote, "contact"), due) };
        list += &row(s(quote, "reference"), &detail, &(badge(&money(n(quote, "total_cents")), "neutral")
            + &route_button("Open", &format!("quotation/{}", id), "btn small") + &print_menu("quotation", id, "", false)));
    }
    if list.is_empty() { list = empty("No matching quotations", "Create a quotation from the product catalog."); }
    block("Quotations", "", &(search(state, "Reference or customer", false) + &list + &pager(state)))
}
pub(crate) fn quotation(state: &State) -> String {
    let quote = &state.data;
    let details = [
        ("Customer", s(quote, "contact")),
        ("Date", s(quote, "created_at").get(..10).unwrap_or("")),
        ("Valid until", s(quote, "valid_until")),
        ("Notes", s(quote, "notes")),
    ].into_iter().filter(|pair| !pair.1.is_empty())
        .map(|(label, value)| format!("<div><dt>{}</dt><dd>{}</dd></div>", label, esc(value))).collect::<String>();
    let lines = rows(quote).iter().map(|item|
        row(s(item, "product_name"), &format!("{} × {} · Discount {}", n(item, "quantity"), money(n(item, "unit_cents")), money(n(item, "discount_cents"))),
            &format!("<strong>{}</strong>", money(n(item, "net_cents"))))).collect::<String>();
    let metrics = totals(quote);
    block(s(quote, "reference"), "", &format!(r#"<div class="small-actions">{}</div><dl class="detail-list">{}</dl>{}{}"#,
        print_menu("quotation", s(quote, "id"), "", true), details, lines, metrics))
}
pub(crate) fn totals(record: &Value) -> String {
    let format_row = |label: &str, value: i64| format!(r#"<div class="total"><span>{}</span><strong>{}</strong></div>"#, label, money(value));
    let line = n(record, "line_discount_cents");
    let bill = n(record, "bill_discount_cents");
    let mut output = String::new();
    if line + bill > 0 { output += &format_row("Subtotal", n(record, "subtotal_cents")); }
    if line > 0 { output += &format_row("Product discounts", -line); }
    if bill > 0 { output += &format_row("Bill discount", -bill); }
    output += &format_row("Total", n(record, "total_cents"));
    if record["immediate_paid_cents"].is_number() {
        output += &format_row(if s(record, "kind").ends_with("_return") { "Account refund" } else { "Paid at checkout" }, n(record, "immediate_paid_cents"));
    }
    let credit = n(record, "debt_credit_cents");
    if credit > 0 { output += &format_row("Applied to outstanding balance", credit); }
    let due = n(record, "outstanding_cents");
    if due > 0 { output += &format_row("Outstanding", due); }
    output
}
pub(crate) fn reports(state: &State) -> String {
    let routes = report_types(state).map(|(key, title, _, _)| route_button(title, &format!("reports/{}", key), if *key == state.selected() { "btn primary small" } else { "btn small" })).collect::<String>();
    let ranged = report_types(state).find(|item| item.0 == state.selected()).is_some_and(|item| item.3);
    let from = s(&state.data, "from");
    let to = s(&state.data, "to");
    let filter = if ranged { format!(r#"<div class="form-grid">{}{}</div>"#,
        field("Start date", "from", "date", from, "required"), field("End date", "to", "date", to, "required")) } else { String::new() };
    let fields = filter + &field("Filter report", "q", "search", &state.query, r#"id="report-search" data-live-search="report" maxlength="100""#);
    let params = format!("from={}&to={}&q={}&", query(from), query(to), query(&state.query));
    let menu = print_menu("report", state.selected(), &params, false);
    let download = format!(r#"<a class="btn primary" href="/api/print/report/{}?{}download=pdf" download>Download PDF</a>"#, esc(state.selected()), esc(&params));
    let headers = items(&state.data["headers"]).iter().map(|value| format!("<th scope=\"col\">{}</th>", esc(value.as_str().unwrap_or("")))).collect::<String>();
    let rows = items(&state.data["rows"]).iter().map(|value| format!("<tr>{}</tr>", items(value).iter().map(|cell| format!("<td>{}</td>", esc(cell.as_str().unwrap_or("")))).collect::<String>())).collect::<String>();
    let totals = items(&state.data["totals"]).iter().map(|value| {
        let pair = items(value);
        if pair.len() != 2 { return String::new(); }
        format!(r#"<div class="total"><span>{}</span><strong>{}</strong></div>"#, esc(pair[0].as_str().unwrap_or("")), esc(pair[1].as_str().unwrap_or("")))
    }).collect::<String>();
    let record_count = n(&state.data, "count");
    let body = if rows.is_empty() { empty("No matching records", "Try a different date range or filter.") }
        else { format!(r#"<div class="report-scroll" tabindex="0"><table class="report-table"><thead><tr>{}</tr></thead><tbody>{}</tbody></table></div>"#, headers, rows) };
    let caption = if record_count > 40 { format!("{} · Showing first 40 of {} records", s(&state.data, "caption"), record_count) }
        else { format!("{} · {} {}", s(&state.data, "caption"), record_count, if record_count == 1 { "record" } else { "records" }) };
    let controls = format!(r#"<nav class="quick-nav report-nav" aria-label="Report types">{}</nav>{}"#, routes, form("report-filter", "", &fields, "Run report"));
    block("Report selection", "", &controls) + &block(s(&state.data, "title"), &caption,
        &format!(r#"<div class="small-actions">{}{}</div>{}{}"#, download, menu, body, totals))
}
