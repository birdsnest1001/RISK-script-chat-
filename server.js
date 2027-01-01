// risk relay: tiny message relay, no dependencies. speaks the same small API as ntfy.sh
//   POST /<channel>                 body = message text            -> broadcast to everyone on the channel
//   GET  /<channel>/json?poll=1&since=<id|90s>                     -> recent messages (newline separated json)
//   WS   /<channel>/ws?since=90s                                   -> live stream of messages
const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 8080;
const KEEP_MS = 10 * 60 * 1000; // how long a message stays available for late joiners
const KEEP_MAX = 300; // max stored messages per channel
const MAX_BODY = 2048; // bytes per message
const POSTS_PER_10S = 40; // per IP
const MAX_CHANNELS = 500;

const channels = new Map(); // name -> { msgs: [], subs: Set<socket> }
let counter = 0;

function chan(name) {
  let c = channels.get(name);
  if (!c) {
    if (channels.size >= MAX_CHANNELS) return null;
    c = { msgs: [], subs: new Set() };
    channels.set(name, c);
  }
  return c;
}

function parseSince(v, c) {
  if (!v) return 0;
  const m = /^(\d+)([smh])$/.exec(v);
  if (m) {
    const mult = { s: 1000, m: 60000, h: 3600000 }[m[2]];
    return Date.now() - Number(m[1]) * mult;
  }
  const hit = c.msgs.find((x) => x.id === v);
  return hit ? hit.t : 0;
}

function recent(c, since, afterId) {
  let list = c.msgs.filter((x) => x.t > since);
  if (afterId) {
    const i = c.msgs.findIndex((x) => x.id === afterId);
    if (i >= 0) list = c.msgs.slice(i + 1);
  }
  return list;
}

function event(name, m) {
  return JSON.stringify({ id: m.id, time: Math.floor(m.t / 1000), event: "message", topic: name, message: m.text });
}

function publish(name, c, text) {
  const m = { id: Date.now().toString(36) + (counter++).toString(36), t: Date.now(), text };
  c.msgs.push(m);
  if (c.msgs.length > KEEP_MAX) c.msgs.shift();
  const line = event(name, m);
  for (const s of c.subs) wsSend(s, line);
  return line;
}

// ---- tiny websocket implementation (text frames only) ----
function wsSend(sock, text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    return;
  }
  sock.write(Buffer.concat([header, payload]));
}

function wsControl(sock, opcode, data) {
  data = data || Buffer.alloc(0);
  sock.write(Buffer.concat([Buffer.from([0x80 | opcode, data.length]), data]));
}

function handleFrames(sock, buf, onClose) {
  // we only care about close / ping from clients; ignore everything else
  while (buf.length >= 2) {
    const opcode = buf[0] & 0x0f;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < 4) return buf;
      len = buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      onClose();
      return Buffer.alloc(0);
    }
    const masked = (buf[1] & 0x80) !== 0;
    const total = off + (masked ? 4 : 0) + len;
    if (buf.length < total) return buf;
    let data = buf.slice(off + (masked ? 4 : 0), total);
    if (masked) {
      const key = buf.slice(off, off + 4);
      data = Buffer.from(data.map((b, i) => b ^ key[i % 4]));
    }
    if (opcode === 0x8) {
      onClose();
      return Buffer.alloc(0);
    }
    if (opcode === 0x9) wsControl(sock, 0xa, data);
    buf = buf.slice(total);
  }
  return buf;
}

// ---- rate limit ----
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 10000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > POSTS_PER_10S;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of hits) if (!arr.some((t) => now - t < 10000)) hits.delete(ip);
  for (const [name, c] of channels) {
    c.msgs = c.msgs.filter((m) => now - m.t < KEEP_MS);
    if (!c.msgs.length && !c.subs.size) channels.delete(name);
  }
}, 30000);

function clientIp(req) {
  return (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

function parseUrl(req) {
  const u = new URL(req.url, "http://x");
  const parts = u.pathname.split("/").filter(Boolean);
  const name = parts[0] || "";
  if (!/^[a-z0-9_-]{1,60}$/i.test(name)) return null;
  return { name: name.toLowerCase(), rest: parts[1] || "", q: u.searchParams };
}


// ---- usage log: the script posts here, the server forwards it to YOUR discord webhook ----
// set DISCORD_WEBHOOK in the environment. the webhook link never goes inside the script.
const seenUse = new Map(); // userId -> last time logged
function clip(v, n) {
  return String(v === undefined || v === null || v === "" ? "unknown" : v).slice(0, n);
}
function handleLog(body) {
  const hook = process.env.DISCORD_WEBHOOK;
  if (!hook) return;
  let d;
  try { d = JSON.parse(body); } catch (e) { return; }
  if (!d || !d.uid) return;
  const red = d.v === "red";
  const key = (red ? "r" : "p") + String(d.uid);
  if (Date.now() - (seenUse.get(key) || 0) < 30 * 60 * 1000) return; // one log per user per 30 minutes
  seenUse.set(key, Date.now());
  const fields = [
    ["Roblox user", clip(d.name, 40) + " (" + clip(d.display, 40) + ")"],
    ["Roblox ID", clip(d.uid, 20)],
    ["Country", clip(d.country, 10)],
    ["HWID", clip(d.hwid, 100)],
    ["Discord user", clip(d.dname, 60)],
    ["Discord ID", clip(d.did, 30)],
    ["Executor", clip(d.exec, 40)],
    ["Game", clip(d.place, 20)],
  ].map(([name, value]) => ({ name, value: "`" + value.replace(/`/g, "'") + "`", inline: true }));
  fetch(hook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: "risk usage",
      allowed_mentions: { parse: [] },
      embeds: [{ title: red ? "risk red used" : "risk purple used", color: red ? 0xe0202a : 0x8a3ffc, fields, timestamp: new Date().toISOString() }],
    }),
  }).catch(() => {});
}
setInterval(() => {
  const now = Date.now();
  for (const [k, t] of seenUse) if (now - t > 3600000) seenUse.delete(k);
}, 600000);

// ---- private viewer: open /view?key=YOUR_VIEW_KEY in a browser ----
const VIEW_KEY = process.env.VIEW_KEY || "";
function viewData() {
  const c = channels.get("riskpurplerisk");
  const now = Date.now();
  const online = new Map();
  const messages = [];
  if (c) {
    for (const m of c.msgs) {
      let d;
      try { d = JSON.parse(m.text); } catch (e) { continue; }
      if (!d || !d.u) continue;
      if (now - m.t < 80000) online.set(d.u, String(d.n || d.u));
      if (d.k === "m") messages.push({ t: m.t, n: String(d.n || d.u), text: String(d.t || "") });
    }
  }
  return { online: [...online.values()], messages: messages.slice(-200) };
}
const VIEW_HTML = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>risk chat</title>
<style>body{background:#0e0818;color:#eee;font:14px system-ui,sans-serif;margin:0;padding:16px}
h1{font-size:16px;color:#be82ff;margin:0 0 4px}#on{color:#9a78c8;margin-bottom:12px;font-size:13px}
.m{padding:3px 0;border-bottom:1px solid #1d1230}.t{color:#7a5aa8;font-size:11px;margin-right:6px}.n{color:#c9a0ff;font-weight:600}</style>
<h1>RISK CHAT</h1><div id="on"></div><div id="log"></div><form id="f" style="position:sticky;bottom:0;background:#0e0818;padding:10px 0 0;display:flex;gap:8px"><input id="i" autocomplete="off" maxlength="200" placeholder="type as owner and press enter" style="flex:1;background:#1d1230;color:#eee;border:1px solid #4a2a7a;border-radius:6px;padding:10px;font-size:14px"><button style="background:#7a3ae0;color:#fff;border:0;border-radius:6px;padding:0 16px">send</button></form>
<script>
const key=new URLSearchParams(location.search).get("key")||"";
async function tick(){try{const r=await fetch("/view/data?key="+encodeURIComponent(key));if(!r.ok){document.getElementById("on").textContent="wrong key";return}
const d=await r.json();document.getElementById("on").textContent=d.online.length+" online: "+(d.online.join(", ")||"nobody");
const l=document.getElementById("log");const stick=innerHeight+scrollY>=document.body.scrollHeight-40;l.innerHTML="";
for(const m of d.messages){const e=document.createElement("div");e.className="m";const t=document.createElement("span");t.className="t";t.textContent=new Date(m.t).toLocaleTimeString();
const n=document.createElement("span");n.className="n";n.textContent=m.n+": ";e.append(t,n,document.createTextNode(m.text));l.append(e)}
if(stick)scrollTo(0,document.body.scrollHeight)}catch(e){}}
document.getElementById("f").onsubmit=async e=>{e.preventDefault();const i=document.getElementById("i"),t=i.value.trim();if(!t)return;i.value="";
await fetch("/view/send?key="+encodeURIComponent(key),{method:"POST",body:t});tick()};
tick();setInterval(tick,3000);
</script>`;

const server = http.createServer((req, res) => {
  if (req.url === "/" || req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("risk relay ok\n");
  }
  if (req.method === "POST" && req.url === "/log") {
    if (limited(clientIp(req))) {
      res.writeHead(429);
      return res.end();
    }
    const chunks = [];
    let size = 0;
    req.on("data", (d) => {
      size += d.length;
      if (size <= 2048) chunks.push(d);
    });
    req.on("end", () => {
      if (size <= 2048) handleLog(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200);
      res.end("ok");
    });
    return;
  }
  if (req.url.startsWith("/changes")) {
    const u = new URL(req.url, "http://x");
    const CKEY = process.env.CHANGELOG_KEY || "";
    if (!CKEY || u.searchParams.get("key") !== CKEY) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    if (u.pathname === "/changes/post" && req.method === "POST") {
      if (limited(clientIp(req))) {
        res.writeHead(429);
        return res.end();
      }
      const chunks = [];
      let size = 0;
      req.on("data", (d) => {
        size += d.length;
        if (size <= 16384) chunks.push(d);
      });
      req.on("end", async () => {
        let d;
        try { d = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) { d = null; }
        const hook = process.env.CHANGELOG_WEBHOOK || process.env.DISCORD_WEBHOOK;
        if (!d || !hook || size > 16384) {
          res.writeHead(400);
          return res.end(hook ? "bad request" : "no webhook set");
        }
        const bullets = (t) => String(t || "").split("\n").map((x) => x.trim()).filter(Boolean).map((x) => "\u2023 " + x.replace(/^[-*\u2022\u2023]\s*/, "")).join("\n");
        const bar = "\u203e".repeat(0) + "_".repeat(26);
        const build = (name, color, nw, imp) => {
          const nb = bullets(nw), ib = bullets(imp);
          if (!nb && !ib) return null;
          let desc = bar + "\n**RECENT CHANGES**\n" + bar + "\n";
          if (nb) desc += "\n\ud83d\udfe2 **NEW FEATURES**\n" + nb + "\n";
          if (ib) desc += "\n\ud83d\udd35 **IMPROVED**\n" + ib + "\n";
          desc += "\n" + bar;
          return { title: "\ud83d\udcdc " + name + " \u2014 Changelog", description: desc.slice(0, 4000), color, footer: { text: name } };
        };
        const embeds = [];
        const pe = build("risk rage script", 0x8a3ffc, d.purpleNew, d.purpleImp);
        const re = build("risk closet script", 0xe0202a, d.redNew, d.redImp);
        if (pe) embeds.push(pe);
        if (re) embeds.push(re);
        if (!embeds.length) {
          res.writeHead(400);
          return res.end("nothing to post");
        }
        try {
          const r = await fetch(hook, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ username: "risk changelog", allowed_mentions: { parse: [] }, embeds }),
          });
          res.writeHead(r.ok ? 200 : 502);
          res.end(r.ok ? "posted" : "discord refused it");
        } catch (e) {
          res.writeHead(502);
          res.end("failed");
        }
      });
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>risk changelog</title>
<body style="font:15px system-ui;background:#0d0b14;color:#e8e3f5;max-width:640px;margin:24px auto;padding:0 16px">
<h2>risk changelog</h2>
<p style="color:#9a90b8">one change per line. leave a box empty to skip it. purple posts as "risk rage script", red as "risk closet script".</p>
<h3 style="color:#b98cff">risk rage script (purple)</h3>
<textarea id=pn rows=5 placeholder="new features" style="width:100%;padding:8px;margin:4px 0;background:#181326;color:#fff;border:1px solid #3a2f5c"></textarea>
<textarea id=pi rows=4 placeholder="improved" style="width:100%;padding:8px;margin:4px 0;background:#181326;color:#fff;border:1px solid #3a2f5c"></textarea>
<h3 style="color:#ff6a72">risk closet script (red)</h3>
<textarea id=rn rows=5 placeholder="new features" style="width:100%;padding:8px;margin:4px 0;background:#181326;color:#fff;border:1px solid #3a2f5c"></textarea>
<textarea id=ri rows=4 placeholder="improved" style="width:100%;padding:8px;margin:4px 0;background:#181326;color:#fff;border:1px solid #3a2f5c"></textarea>
<button id=b style="padding:10px 18px;background:#8a3ffc;color:#fff;border:0;cursor:pointer">post to discord</button> <span id=m></span>
<script>
const key=new URLSearchParams(location.search).get("key");
b.onclick=async()=>{m.textContent="...";const x=await fetch("/changes/post?key="+encodeURIComponent(key),{method:"POST",body:JSON.stringify({purpleNew:pn.value,purpleImp:pi.value,redNew:rn.value,redImp:ri.value})});m.textContent=await x.text();if(x.ok){pn.value=pi.value=rn.value=ri.value=""}};
</script>`);
  }
  if (req.url.startsWith("/view")) {
    const u = new URL(req.url, "http://x");
    if (!VIEW_KEY || u.searchParams.get("key") !== VIEW_KEY) {
      res.writeHead(403);
      return res.end("forbidden");
    }
    if (u.pathname === "/view/send" && req.method === "POST") {
      if (limited(clientIp(req))) {
        res.writeHead(429);
        return res.end();
      }
      const chunks = [];
      let size = 0;
      req.on("data", (d) => {
        size += d.length;
        if (size <= 1024) chunks.push(d);
      });
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8").trim().slice(0, 200);
        const c2 = chan("riskpurplerisk");
        if (!text || !c2) {
          res.writeHead(400);
          return res.end();
        }
        publish("riskpurplerisk", c2, JSON.stringify({ k: "m", u: 1, n: process.env.OWNER_NAME || "owner", j: "web", t: text }));
        res.writeHead(200);
        res.end("ok");
      });
      return;
    }
    if (u.pathname === "/view/data") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify(viewData()));
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(VIEW_HTML);
  }
  const p = parseUrl(req);
  if (!p) {
    res.writeHead(404);
    return res.end();
  }
  const c = chan(p.name);
  if (!c) {
    res.writeHead(503);
    return res.end();
  }
  if (req.method === "POST" || req.method === "PUT") {
    if (limited(clientIp(req))) {
      res.writeHead(429);
      return res.end("slow down");
    }
    const chunks = [];
    let size = 0;
    req.on("data", (d) => {
      size += d.length;
      if (size <= MAX_BODY) chunks.push(d);
    });
    req.on("end", () => {
      if (size > MAX_BODY || size === 0) {
        res.writeHead(size ? 413 : 400);
        return res.end();
      }
      const line = publish(p.name, c, Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(line);
    });
    return;
  }
  if (req.method === "GET" && p.rest === "json") {
    const since = parseSince(p.q.get("since"), c);
    const after = c.msgs.some((x) => x.id === p.q.get("since")) ? p.q.get("since") : null;
    const list = recent(c, since, after);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    return res.end(list.map((m) => event(p.name, m)).join("\n") + (list.length ? "\n" : ""));
  }
  res.writeHead(404);
  res.end();
});

server.on("upgrade", (req, sock) => {
  const p = parseUrl(req);
  const key = req.headers["sec-websocket-key"];
  if (!p || p.rest !== "ws" || !key) return sock.destroy();
  const c = chan(p.name);
  if (!c) return sock.destroy();
  const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
  c.subs.add(sock);
  const since = parseSince(p.q.get("since"), c);
  for (const m of recent(c, since)) wsSend(sock, event(p.name, m));
  let buf = Buffer.alloc(0);
  const close = () => {
    c.subs.delete(sock);
    sock.destroy();
  };
  sock.on("data", (d) => {
    buf = handleFrames(sock, Buffer.concat([buf, d]), close);
  });
  sock.on("error", close);
  sock.on("close", () => c.subs.delete(sock));
  const ping = setInterval(() => {
    if (sock.destroyed) return clearInterval(ping);
    wsControl(sock, 0x9);
  }, 25000);
  sock.on("close", () => clearInterval(ping));
});

server.listen(PORT, () => console.log("risk relay listening on " + PORT));

// keep a free Render instance awake: ping our own public address every 10 minutes
if (process.env.RENDER_EXTERNAL_URL) {
  setInterval(() => {
    fetch(process.env.RENDER_EXTERNAL_URL + "/health").catch(() => {});
  }, 10 * 60 * 1000);
}
