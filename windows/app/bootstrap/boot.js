const retry = document.getElementById('retry');
function connect() {
  retry.hidden = true;
  document.getElementById('state').textContent = '接続しています…';
  if (navigator.onLine) location.replace(retry.querySelector('a').href);
  setTimeout(() => {
    document.getElementById('state').textContent = '接続を確認しています';
    retry.hidden = false;
  }, navigator.onLine ? 8000 : 0);
}
window.addEventListener('online',connect);
retry.addEventListener('click',e=>{e.preventDefault();connect()});
connect();
