# KinetiKick backend

Accounts for KinetiKick. It keeps a username, height, age, stance, coach settings, and the score and mistakes of each
kick. It never receives videos or pictures. Passwords, recovery codes and sign-ins are stored scrambled, so nobody can
read them in the database.

## On a laptop

```
npm install
npm test        # 55 checks, needs no database
npm run dev     # http://127.0.0.1:8787, keeps test data in .data/
```

Start the app beside it (`npm run dev` in the app's folder): it passes `/api` on to this server.

## Putting it online

Both services have a free plan.

1. **Neon** (neon.com): make an account and a project, then press **Connect** and copy the connection string.
   It contains a password: paste it only into Render, never into a chat, a file or GitHub.
2. **Render** (render.com): sign in with GitHub, choose **New > Blueprint** and connect this repository.
   Render asks for `DATABASE_URL`: paste the string from Neon, then deploy. The tables are made at the first start.
   To change it later, use the service's **Environment** page.
3. Open `https://<your-service>.onrender.com/api/health`. It should say `{"ok":true}`.
4. In the app's `netlify.toml`, add this with **your own** Render address. Never guess it: passwords are sent there.

   ```toml
   [[redirects]]
     from = "/api/*"
     to = "https://<your-service>.onrender.com/api/:splat"
     status = 200
     force = true
   ```

"Sign up" appears on the site once that is live.

## Good to know

- Render's free server sleeps after 15 quiet minutes and takes about a minute to wake. The app waits for it and says so.
- Nobody under 13 can make an account, and 13 to 17 must tick that a parent or guardian agreed. That is a tick, not proof.
- There is no email. Someone who loses both the password and the recovery code can not get back in.
- Free plans have monthly limits; both sites show how much is used.
