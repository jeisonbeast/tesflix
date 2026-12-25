// The relay must turn one big read (and a seek) into <=1 MB upstream pieces.
import express from 'express';
import crypto from 'node:crypto';
import * as relay from '../lib/rangeproxy.js';
const data = crypto.randomBytes(3_500_000);
let maxAsked = 0;
const up = express();
up.get('/file', (req, res) => {
  const m = /bytes=(\d+)-(\d+)/.exec(req.get('range') || '');
  if (!m) return res.status(403).end();
  const a = +m[1], b = Math.min(+m[2], data.length - 1);
  maxAsked = Math.max(maxAsked, b - a + 1);
  if (b - a + 1 > 1024 * 1024) return res.status(403).end();
  res.status(206).set('Content-Range', `bytes ${a}-${b}/${data.length}`).end(data.subarray(a, b + 1));
});
const s1 = up.listen(0);
const app = express();
app.get('/_relay/:token', relay.handle);
const s2 = app.listen(0);
relay.setPort(s2.address().port);
const url = relay.register(`http://127.0.0.1:${s1.address().port}/file?x=1`, 'X-Test: 1\r\n');
let ok = true;
const all = Buffer.from(await (await fetch(url)).arrayBuffer());
ok &&= all.equals(data);
const part = await fetch(url, { headers: { Range: 'bytes=2000000-' } });
const tail = Buffer.from(await part.arrayBuffer());
ok &&= part.status === 206 && tail.equals(data.subarray(2000000));
console.log(ok && maxAsked <= 1024 * 1024 ? 'ok   relay: big reads and seeks arrive in 1 MB pieces' : `FAIL relay (max piece ${maxAsked})`);
// A link YouTube no longer takes is said to ffmpeg as YouTube said it (the stream route then looks the video up again),
// with the file's size known from its link (`clen`) or not.
up.get('/gone', (req, res) => res.status(403).end());
up.get('/nofile', (req, res) => res.status(404).end());
const g1 = await fetch(relay.register(`http://127.0.0.1:${s1.address().port}/gone?clen=5000000`, ''), { headers: { Range: 'bytes=1000-' } });
const g2 = await fetch(relay.register(`http://127.0.0.1:${s1.address().port}/nofile`, ''));
const passed = g1.status === 403 && g2.status === 404;
console.log(passed ? 'ok   relay: a refused link answers 403/404 as the source did, before anything is sent' : `FAIL relay: refused link answered ${g1.status}, ${g2.status}`);
ok &&= passed;
// A file fetched ahead: its start comes from memory, the rest from the source, the bytes as they are; a source that sends whole
// files isn't kept, and plays as any other.
const asked = [];
up.get('/x', (req, res) => { const m = /bytes=(\d+)-(\d+)/.exec(req.get('range') || ''); asked.push(+m[1]); const b = Math.min(+m[2], data.length - 1); res.status(206).set('Content-Range', `bytes ${m[1]}-${b}/${data.length}`).end(data.subarray(+m[1], b + 1)); });
up.get('/whole', (req, res) => res.status(200).end(data));
const X = `http://127.0.0.1:${s1.address().port}/x`, W = `http://127.0.0.1:${s1.address().port}/whole`;
const w1 = relay.ahead(X); relay.ahead(X);
const early = Buffer.from(await (await fetch(relay.register(X, ''), { headers: { Range: 'bytes=0-999' } })).arrayBuffer()); // (while it is still on its way)
await w1; const n = asked.length;
const xAll = Buffer.from(await (await fetch(relay.register(X, ''))).arrayBuffer()), mid = await fetch(relay.register(X, ''), { headers: { Range: 'bytes=3000000-' } }), midB = Buffer.from(await mid.arrayBuffer());
await relay.ahead(W);
const gotAhead = n === 1 && early.equals(data.subarray(0, 1000)) && xAll.equals(data) && midB.equals(data.subarray(3000000)) && mid.headers.get('content-range') === `bytes 3000000-${data.length - 1}/${data.length}` && asked.slice(1).every(a => a === 3 * relay.CHUNK);
console.log(gotAhead ? 'ok   relay: a file fetched ahead starts from memory, asked for once, and goes on from the source' : `FAIL relay: fetched ahead (${asked})`);
ok &&= gotAhead;
s1.close(); s2.close();
if (!ok) process.exit(1);
