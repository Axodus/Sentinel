// No URL or default dialer. The caller owns admission and provides the socket.
// Reconnects retain the subscription and never cause an unmetered REST fetch.
export function webSocketTransport(openSocket,{schedule=setTimeout,cancel=clearTimeout}={}) {
  return {connect(streams,handlers) {
    const names=Object.freeze([...streams]);
    if (!names.length || names.length>1000 || new Set(names).size!==names.length ||
      names.some(name=>!/^[a-z0-9]{2,20}usdt@kline_(?:5m|30m)$/.test(name))) throw Error('INVALID_M5_STREAM');
    let current, timer, closed=false, attempts=0;
    function retry() {
      if (closed || timer) return;
      handlers.close();
      if (attempts<5) timer=schedule(()=>{timer=null;connect();},1000*2**attempts++);
    }
    function connect() {
      if(closed)return;
      let socket;
      try { socket=openSocket(names); } catch { retry();return; }
      current=socket;
      socket.onopen=()=>{if(current===socket)handlers.open();};
      socket.onmessage=event=>{
        if(current===socket) return handlers.message(event.data);
      };
      socket.onclose=()=>{
        if(current!==socket)return;
        current=null;
        retry();
      };
      socket.onerror=()=>{if(current===socket)socket.close();};
    }
    connect();
    return {close() {
      closed=true;
      if(timer)cancel(timer);
      const socket=current;
      current=null;
      socket?.close();
    }};
  }};
}
