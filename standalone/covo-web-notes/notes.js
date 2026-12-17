const note = document.getElementById('note');
const status = document.getElementById('status');
const storageKey = 'covo-web.notes.v1';

try {
  note.value = localStorage.getItem(storageKey) ?? '';
  if (note.value) status.textContent = '保存済み';
} catch {
  status.textContent = 'このブラウザーでは自動保存できません';
}

note.addEventListener('input', () => {
  try {
    localStorage.setItem(storageKey, note.value);
    status.textContent = '保存済み';
  } catch {
    status.textContent = '自動保存できません。テキストを保存してください';
  }
});

window.addEventListener('storage', (event) => {
  if (event.key !== storageKey && event.key !== null) return;
  note.value = localStorage.getItem(storageKey) ?? '';
  status.textContent = '別のタブのメモを反映しました';
});

document.getElementById('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([note.value], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'memo.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
