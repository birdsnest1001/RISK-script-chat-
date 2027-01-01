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

SEE THE CHAT IN A BROWSER (optional)
   In Render: your service -> Environment -> Add Environment Variable
     name:  VIEW_KEY     value: any password you choose (letters and numbers)
   Render redeploys. Then open:  https://YOUR-LINK/view?key=YOUR_PASSWORD
   It shows who is online and the last 200 messages, refreshing every 3 seconds.
   Without VIEW_KEY set, the page is switched off. Don't share the link, anyone with it can read the chat.

KEEPING IT AWAKE (Render free plan)
   The server pings its own public address every 10 minutes, which stops Render from putting it to sleep.
   A free service has about 750 hours per month, enough to stay up all month.

CHANGELOG TO DISCORD (optional)
   In Render -> Environment add:
     CHANGELOG_KEY      any password you choose
     CHANGELOG_WEBHOOK  a Discord webhook for your changelog channel (falls back to DISCORD_WEBHOOK)
   Then open  https://YOUR-LINK/changes?key=YOUR_PASSWORD
   Write a few changes (one per line), press post. Purple goes out in a purple embed, red in a red one.
