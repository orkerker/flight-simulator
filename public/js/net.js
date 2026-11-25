// WebSocket link to the relay server, with automatic reconnect.
// role: 'sim' (the computer) or 'phone' (the controller).
// room: the pairing code; only a simulator and phone with the same code talk to each other.
export class Connection {
  constructor(role, room, onMessage, onChange) {
    this.role = role;
    this.room = room;
    this.onMessage = onMessage;
    this.onChange = onChange || (() => {});
    this.open = false;
    this.connect();
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = (this.ws = new WebSocket(`${proto}://${location.host}/ws`));
    ws.onopen = () => {
      this.open = true;
      ws.send(JSON.stringify({ type: 'hello', role: this.role, room: this.room }));
      this.onChange(true);
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.onMessage(msg);
    };
    ws.onclose = () => {
      const was = this.open;
      this.open = false;
      if (was) this.onChange(false);
      setTimeout(() => this.connect(), 1000);
    };
    ws.onerror = () => ws.close();
  }

  send(obj) {
    if (this.open && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }
}
