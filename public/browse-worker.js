// Browser's frame taker (public/browse.js), for a browser that hands a connection's frames to a worker
// (RTCRtpScriptTransform). `pass`: frames go on to the browser's own decoder as they came, and only a tick is posted;
// otherwise each frame is posted to the page and goes no further (the page decodes it itself).
onrtctransform = (e) => {
  const t = e.transformer, o = t.options || {};
  const reader = t.readable.getReader(), writer = t.writable.getWriter();
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      if (o.pass) { await writer.write(value); continue; }
      const data = value.data;
      postMessage({ kind: o.kind, type: value.type || '', data }, [data]);
    }
  })().catch(() => {});
};
