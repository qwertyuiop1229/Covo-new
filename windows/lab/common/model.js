// Reference model for the lab. It has no network or production credentials.
class NoticeLedger {
  constructor(state) {
    this.state = state ?? { live:[], closed:[], revoked:[], seen:{}, online:true, backlog:[] };
  }
  apply(event) {
    const {action, scope, id, seq} = event;
    const s = this.state, key = scope + ':' + id;
    if (!s.online && ['remoteRead','remove','post'].includes(action)) {
      s.backlog.push({action,scope,id,seq});
      return null;
    }
    const close = item => {
      if (!s.closed.includes(item.key)) s.closed.push(item.key);
      s.live = s.live.filter(entry => entry.key !== item.key);
    };
    switch (action) {
      case 'post':
        if (!s.revoked.includes(scope) && !s.closed.includes(key) &&
            !s.live.some(item => item.key === key) && seq > (s.seen[scope] ?? 0)) {
          s.live.push({key,id,seq,scope});
        }
        break;
      case 'read':
      case 'remoteRead':
        s.seen[scope] = Math.max(s.seen[scope] ?? 0,seq);
        s.live.filter(item => item.scope === scope && item.seq <= seq).forEach(close);
        break;
      case 'revoke':
        s.revoked.push(scope);
        s.live.filter(item => item.scope === scope).forEach(close);
        break;
      case 'remove':
      case 'dismiss': close({key}); break;
      case 'activate': return s.live.find(item => item.key === key)?.scope ?? null;
      case 'disconnect': s.online = false; break;
      case 'reconnect':
        s.online = true;
        for (const entry of s.backlog.splice(0)) this.apply(entry);
        break;
      case 'restart': this.state = JSON.parse(JSON.stringify(s)); break;
      case 'editHint': break;
      default: throw Error('Unknown action');
    }
    return null;
  }
}
globalThis.NoticeLedger = NoticeLedger;
