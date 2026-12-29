const chat = document.getElementById('chat'), result = document.getElementById('result');
const tabs = document.getElementById('tabs');
const switcher = document.createElement('nav');
tabs.after(switcher);
const conversations = Array.from({length:9}, (_,i) => ({
  name:'会話 ' + (i+1),
  posts:Array.from({length:40}, (_,n) => (i+1) + ' / ' + (n+1) + '　未読メッセージの確認')
}));
for (const count of [1,9]) {
  const button = document.createElement('button');
  button.textContent = count + ' タブ';
  button.onclick = () => {
    for (const item of tabs.children) item.setAttribute('aria-pressed', String(item === button));
    switcher.replaceChildren();
    for (const conversation of conversations.slice(0,count)) {
      const tab = document.createElement('button');
      tab.textContent = conversation.name;
      tab.onclick = () => {
        for (const item of switcher.children) item.setAttribute('aria-pressed',String(tab === item));
        chat.replaceChildren(...conversation.posts.map(post => {
          const row = document.createElement('article');
          row.textContent = post;
          return row;
        }));
        chat.scrollTop = chat.scrollHeight;
      };
      switcher.append(tab);
    }
    switcher.firstChild.click();
  };
  tabs.append(button);
}
tabs.firstChild.click();
function replay() {
  let total = 0;
  for (const [name,events] of Object.entries(covoCases)) {
    const ledger = new NoticeLedger();
    for (const {remaining,route,...input} of events) {
      const destination = ledger.apply(input);
      const ids = ledger.state.live.map(({scope,id}) => {
        if (scope.startsWith('second/')) return 'second:' + id;
        if (scope.endsWith('/2')) return 'rejoined:' + id;
        return id;
      });
      if (JSON.stringify(ids) !== JSON.stringify(remaining) || destination !== route) {
        throw Error(name + ' ' + input.action + ' ' + input.id);
      }
      total++;
    }
  }
  return total;
}
document.getElementById('run').onclick = () => {
  performance.mark('replay-start');
  try {
    const n = replay();
    performance.mark('replay-end');
    performance.measure('replay','replay-start','replay-end');
    result.textContent = n + ' 件合格';
  } catch (e) {
    result.textContent = '不一致 ' + e.message;
    throw e;
  }
};
requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('chat-rendered')));

window.openLabRoom = n => {
  tabs.lastChild.click();
  switcher.children[n-1].click();
};
const host = window.__TAURI__?.core ?? window.desktopLab;
if (host) {
  for (const [label,command] of [['通知を試す','lab_notice'],['既読にする','lab_read']]) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => host.invoke(command).catch(error => {result.textContent = String(error)});
    result.before(button);
  }
  tabs.lastChild.click();
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    const mode = await host.invoke('lab_ready',{events:replay(),tabs:switcher.children.length});
    if(mode==='bench') await runBench(host);
  }));
}
