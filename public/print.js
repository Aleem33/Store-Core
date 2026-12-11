document.getElementById('print-button').addEventListener('click', () => window.print());

if (document.body.dataset.autoPrint === 'true') {
  const createdByCheckout = Boolean(window.opener);
  if (createdByCheckout) window.opener = null;
  window.addEventListener('afterprint', () => {
    if (createdByCheckout) window.close();
    if (window.parent !== window) window.parent.postMessage('storecore:receipt-printed', location.origin);
  }, { once: true });
  const printWhenReady = () => Promise.resolve(document.fonts?.ready).then(() => setTimeout(() => window.print(), 0));
  if (document.readyState === 'complete') printWhenReady();
  else window.addEventListener('load', printWhenReady, { once: true });
}
