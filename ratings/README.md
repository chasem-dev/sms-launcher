# Ratings server

Players rate mods and levels 1 to 5 stars on the launcher's Mods and Levels pages, one vote each per
Discord account (accounts younger than 7 days can't rate). This folder is the server: a Cloudflare Worker
(`worker.mjs`) with a D1 database (`schema.sql`). Both are free on Cloudflare's free plan.

## Setting it up (once)

1. **Cloudflare:** make an account at dash.cloudflare.com.
   - Storage & Databases, D1, Create: name it `sms-ratings`. Open its Console and paste each line of `schema.sql` (its text, not its name), Execute after each.
   - Compute (Workers), Create, Start with Hello World: name it `sms-ratings`, Deploy. Its address is shown,
     like `https://sms-ratings.<your-name>.workers.dev`.
   - Edit code: replace everything with the text of `worker.mjs`, Deploy.
   - Settings, Bindings, Add, D1 database: variable name `DB`, database `sms-ratings`.
2. **Discord:** discord.com/developers/applications, New Application (name it SMS Launcher; players see the name).
   - OAuth2: copy the Client ID. Reset Secret and copy the Client Secret.
   - OAuth2, Redirects, Add: `https://sms-ratings.<your-name>.workers.dev/callback`, Save.
3. **Back in the Worker:** Settings, Variables and Secrets, Add:
   - `DISCORD_CLIENT_ID` (Text): the Client ID
   - `DISCORD_CLIENT_SECRET` (Secret): the Client Secret
   - `SECRET` (Secret): any long random text (40 letters or more). Changing it later signs everyone out.
   - optional `MIN_ACCOUNT_DAYS` (Text): how old a Discord account must be to rate, 7 if not set
4. **Turn it on in the launcher:** put the address in `ratings.json` at the top of this repository on main:
   `{ "url": "https://sms-ratings.<your-name>.workers.dev" }`. Launchers read it each time, no release needed.
   With an empty `url` the launcher shows no ratings.

The launcher only lets a player rate what they have installed; the server only takes mods and levels in
`mods.json` and `levels.json` on main. Only a keyed hash of each Discord id is stored, not the id or name.
