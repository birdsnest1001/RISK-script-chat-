RISK RELAY  -  your own message server for the Risk Chat and Risk User Tags

It has no dependencies. You only need Node 18 or newer, or Docker.

1) RUN IT
   node server.js           (listens on port 8080, or the PORT environment variable)

2) PUT IT ON THE INTERNET (it must be reachable by https so Roblox executors can use it)
   Easy way: a free host that runs Node or Docker (Render, Railway, Fly.io, Koyeb, etc.)
     - create a new "web service" from this folder (upload it, or put it on GitHub first)
     - start command:  node server.js     (or use the Dockerfile)
     - the host gives you a link like  https://risk-relay-abc.onrender.com
   On your own server: run it behind a reverse proxy that does https (Caddy or nginx).
   Check it: open  https://YOUR-LINK/health  in a browser. It should say "risk relay ok".
   Note: free hosts sometimes go to sleep after a while. The first connection can take a minute.

3) POINT THE SCRIPT AT IT
   In the Risk Chat window there is a "relay" box. Paste your link (no slash at the end), press Enter.
   Everyone using the script needs the same relay and the same channel key (default: risk).
   To make it the default for everyone, edit this line in risk_purple.lua:
     RelayUrl = "https://ntfy.sh",
   and put your link between the quotes.

Limits built in: 40 posts per 10 seconds per address, messages up to 2048 bytes,
messages are kept 10 minutes in memory only. Nothing is written to disk. Not encrypted at the message level.
