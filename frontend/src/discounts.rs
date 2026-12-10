use super::*;

#[derive(Clone)]
pub(super) struct Draft {
    pub mode: String,
    pub value: String,
}
impl Default for Draft {
    fn default() -> Self { Self { mode: "pkr".into(), value: String::new() } }
}
impl Draft {
    pub fn payload(&self) -> Value { json!({ "mode": self.mode, "value": self.value }) }
    pub fn cents_off(&self, base: i64) -> Option<i64> {
        let minor = minor_units(&self.value)?;
        if self.mode == "percent" {
            if minor > 10_000 { return None; }
            Some(((i128::from(base) * i128::from(minor) + 5_000) / 10_000) as i64)
        } else if self.mode == "pkr" && minor <= base {
            Some(minor)
        } else { None }
    }
}
pub(super) fn minor_units(value: &str) -> Option<i64> {
    let value = value.trim();
    if value.is_empty() { return Some(0); }
    let (whole, fraction) = value.split_once('.').unwrap_or((value, ""));
    if whole.is_empty() || whole.len() > 9 || !whole.bytes().all(|c| c.is_ascii_digit())
        || fraction.len() > 2 || !fraction.bytes().all(|c| c.is_ascii_digit()) { return None; }
    let fractional = match fraction.len() { 0 => 0, 1 => fraction.parse::<i64>().ok()? * 10, _ => fraction.parse().ok()? };
    Some(whole.parse::<i64>().ok()? * 100 + fractional)
}
pub(super) struct Totals {
    pub subtotal: i64,
    pub line: i64,
    pub bill: i64,
    pub due: i64,
}
pub(super) fn totals(cart: &[SaleItem], bill: &Draft, quote: bool) -> Option<Totals> {
    let mut subtotal = 0i64;
    let mut line = 0;
    for item in cart {
        let gross = item.unit_price(quote).checked_mul(item.quantity)?;
        subtotal = subtotal.checked_add(gross)?;
        if subtotal > 99_999_999_999 { return None; }
        line += item.discount.cents_off(gross)?;
    }
    let bill = bill.cents_off(subtotal - line)?;
    Some(Totals { subtotal, line, bill, due: subtotal - line - bill })
}
