let active;

function viewport() {
  const view = window.visualViewport;
  return {
    left: view?.offsetLeft || 0, top: view?.offsetTop || 0,
    width: view?.width || document.documentElement.clientWidth,
    height: view?.height || document.documentElement.clientHeight
  };
}

function place(details) {
  const trigger = details.querySelector('summary');
  const menu = details.querySelector('div');
  const view = viewport();
  const margin = 8;
  const gap = 5;
  const maxWidth = Math.max(0, view.width - 2 * margin);
  menu.style.maxWidth = maxWidth + 'px';
  menu.style.minWidth = Math.min(155, maxWidth) + 'px';
  menu.style.maxHeight = Math.max(0, view.height - 2 * margin) + 'px';
  const anchor = trigger.getBoundingClientRect();
  const box = menu.getBoundingClientRect();
  const aligned = getComputedStyle(trigger).direction === 'rtl' ? anchor.left : anchor.right - box.width;
  const left = Math.max(view.left + margin, Math.min(aligned, view.left + view.width - margin - box.width));
  const below = view.top + view.height - margin - anchor.bottom - gap;
  const above = anchor.top - gap - view.top - margin;
  const openBelow = box.height <= below || below >= above;
  const height = Math.max(0, Math.min(box.height, Math.max(openBelow ? below : above, 0)));
  const proposed = openBelow ? anchor.bottom + gap : anchor.top - gap - height;
  menu.style.maxHeight = height + 'px';
  menu.style.left = left + 'px';
  menu.style.top = Math.max(view.top + margin, Math.min(proposed, view.top + view.height - margin - height)) + 'px';
}

function close() {
  if (!active) return;
  const details = active;
  active = undefined;
  if (!details.isConnected) return;
  details.open = false;
  details.querySelector('div').hidePopover?.();
}

document.addEventListener('toggle', event => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement) || !details.matches('.print-menu')) return;
  if (!details.open) {
    if (active === details) close();
    return;
  }
  if (active && active !== details) close();
  active = details;
  details.querySelector('div').showPopover?.();
  place(details);
}, true);

document.addEventListener('pointerdown', event => {
  if (active && !active.contains(event.target)) close();
});
document.addEventListener('click', event => {
  if (active && event.target.closest?.('.print-menu a')) close();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !active) return;
  const trigger = active.querySelector('summary');
  close();
  trigger.focus();
});
function reposition() {
  if (!active?.isConnected) { active = undefined; return; }
  const trigger = active.querySelector('summary').getBoundingClientRect();
  const view = viewport();
  if (trigger.bottom < view.top || trigger.top > view.top + view.height) close();
  else place(active);
}

window.addEventListener('resize', reposition);
window.addEventListener('scroll', reposition, { capture: true, passive: true });
window.visualViewport?.addEventListener('resize', reposition);
window.visualViewport?.addEventListener('scroll', reposition);
