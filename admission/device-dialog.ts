export function styleDeviceDialog(dialog: HTMLDialogElement, source?: Element | null) {
  if (!source) return;
  const theme = getComputedStyle(source);
  for (const name of ['bg-floating','bg-input','bg-elevated','bg-modifier-hover','text-primary','text-secondary','text-link','border-strong','border-subtle']) {
    const token = '--dc-' + name;
    const value = theme.getPropertyValue(token);
    if (value) dialog.style.setProperty(token, value);
  }
}
export function openDeviceDialog(box: HTMLElement, label: string) {
  if (box.querySelector('dialog[data-device-approval]')) return;
  const dialog = document.createElement('dialog');
  dialog.dataset.deviceApproval = '';
  dialog.className = 'covo-utility-dialog covo-device-dialog';
  dialog.setAttribute('aria-label', label);
  styleDeviceDialog(dialog, box.querySelector('[data-next-workspace]')??box.querySelector('[data-theme]'));
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
  dialog.addEventListener('close', () => dialog.remove(), {once:true});
  box.append(dialog);
  try { dialog.showModal(); }
  catch { dialog.remove(); return; }
  return dialog;
}
