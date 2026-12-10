use super::*;

pub(crate) fn delete_dialog(store: &Value) -> (String, String) {
    let name = s(store, "name");
    let mut fields = format!(r#"<p class="notice danger">Deleting <strong>{}</strong> permanently removes its accounts, inventory, sales, and payment records.</p>"#, esc(name));
    fields += &field(&format!("Type {} to confirm", name), "confirmation", "text", "", r#"required autocomplete="off" maxlength="150""#);
    ("Delete store".into(), form("delete-store", s(store, "id"), &fields, "Permanently delete store"))
}
pub(crate) fn review_dialog(receipt: &Value) -> (String, String) {
    let fields = file_link(s(receipt, "id"))
        + &select("Payment decision", "status", &(option("confirmed", "Confirm payment", "confirmed") + &option("rejected", "Reject receipt", "confirmed")), true)
        + &field("Review note (optional)", "review_note", "text", "", r#"maxlength="300""#);
    ("Review payment receipt".into(), form("review-receipt", s(receipt, "id"), &fields, "Save review"))
}
fn file_link(id: &str) -> String {
    format!(r#"<a class="btn small" href="/api/subscription/receipts/{}/file" target="_blank" rel="noopener">View receipt</a>"#, query(id))
}
fn table(state: &State, platform: bool) -> String {
    let mut result = String::new();
    for entry in rows(&state.data) {
        let status = match s(entry, "status") {
            "confirmed" => badge("Paid · Confirmed", "good"),
            "rejected" => badge("Rejected", "warn"),
            _ => badge("Awaiting review", "neutral"),
        };
        let header = if platform { format!("{} · {}", s(entry, "store_name"), s(entry, "billing_month")) }
            else { s(entry, "billing_month").to_owned() };
        let actions = if platform && s(entry, "status") == "submitted" {
            button("Review", "review-receipt", s(entry, "id"), "btn small")
        } else { String::new() };
        let note = if s(entry, "review_note").is_empty() { String::new() } else { format!("<small>{}</small>", val(entry, "review_note")) };
        result += &format!(r#"<div class="item-row"><div><strong>{}</strong><small>Submitted {}</small>{}</div><div class="row-actions">{}{}{}</div></div>"#,
            esc(&header), iso_date(s(entry, "submitted_at")), note, status, file_link(s(entry, "id")), actions);
    }
    if result.is_empty() { result = empty("No payment receipts", if platform { "Store owners’ uploads appear here." } else { "Upload your bank receipt after paying for a month." }); }
    result + &pager(state)
}
pub(crate) fn owner(state: &State) -> String {
    let fields = field("Billing month", "billing_month", "month", s(&state.user, "today").get(..7).unwrap_or(""), "required")
        + &field("Bank payment receipt", "receipt", "file", "", r#"required accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf""#)
        + r#"<p class="field-hint">Upload a photo or PDF. You can replace a receipt until payment is confirmed.</p>"#;
    block("Upload payment receipt", "", &form("upload-receipt", "", &fields, "Submit receipt")) + &block("Payment history", "", &table(state, false))
}
pub(crate) fn platform(state: &State) -> String {
    let current = &state.payment_status;
    let options = [("", "All statuses"), ("submitted", "Awaiting review"), ("confirmed", "Confirmed"), ("rejected", "Rejected")]
        .into_iter().map(|(value, label)| option(value, label, current)).collect::<String>();
    let filter = format!(r#"<form class="search payment-filter" data-form="payment-filter">{}{}<button type="submit" class="btn small">Apply filters</button></form>"#,
        field("Billing month", "month", "month", &state.payment_month, ""), select("Review status", "status", &options, false));
    block("Subscription payment receipts", "", &(filter + &table(state, true)))
}
