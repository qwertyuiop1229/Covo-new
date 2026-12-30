export function showDeviceActionNotice(dialog: HTMLDialogElement, message: string) {
  dialog.querySelector('[data-device-action-notice]')?.remove();
  const notice=document.createElement('div');
  notice.dataset.deviceActionNotice='';
  notice.setAttribute('role','status');
  notice.textContent=message;
  dialog.append(notice);
  const timer=setTimeout(()=>notice.remove(),5000);
  dialog.addEventListener('close',()=>{clearTimeout(timer);notice.remove()},{once:true,signal:AbortSignal.timeout(5100)});
}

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
