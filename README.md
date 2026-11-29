# Two Doors Down: setup guide

This folder is the whole website. It has four parts:

| File | What it is |
|---|---|
| `index.html` | The page and its design |
| `app.js` | Everything the app does |
| `config.js` | Where your two Supabase keys go |
| `supabase/schema.sql` | The database: tables, logins and security rules |

You'll do two things: set up the database on **Supabase**, then put the site online with **Vercel**. Both are free. Plan on about 20 minutes.

---

## Part 1: Supabase (the database and logins)

1. Go to **supabase.com** and sign up. Click **New project**.
   - Name: `two-doors-down`
   - Database password: make one and save it somewhere.
   - Region: **East US**, since you're in NYC.
   - Click **Create new project** and wait a minute while it sets up.

2. **Set your host code.** Open `supabase/schema.sql` in any text editor. Near the top, find:
   ```
   host_code text not null default 'CHANGE-ME-2026'
   ```
   Change `CHANGE-ME-2026` to your own secret, like `MARLOWES-HOST-7731`. Anyone who wants a **host** account has to type this code, so only share it with people who should run the waitlist.
   On the line above it, you can also change `Marlowe''s` to your real restaurant's name. Keep the doubled `''` if the name has an apostrophe.

3. **Create the database.** In Supabase, click **SQL Editor** in the left menu, then **New query**. Paste in the whole `schema.sql` file and click **Run**. It should say "Success. No rows returned."

4. **Turn off email confirmation.** Accounts here use a username, not a real email, so Supabase can't send confirmation emails.
   - Go to **Authentication** → **Sign In / Providers** (on some dashboards it's **Providers** → **Email**).
   - Turn **Confirm email** OFF and save.

5. **Copy your two keys.** Go to **Project Settings** → **API** (sometimes called **API Keys** or **Data API**). Copy:
   - **Project URL**, which looks like `https://abcdefgh.supabase.co`
   - The **anon public** key. Newer projects call it the **Publishable** key, starting with `sb_publishable_`. Either one works.

   Paste them into `config.js`:
   ```js
   window.TDD_CONFIG = {
     SUPABASE_URL: "https://abcdefgh.supabase.co",
     SUPABASE_ANON_KEY: "eyJhbGciOi..."
   };
   ```
   This key is meant to be public. The database's security rules decide what each person can do. **Never** paste the `service_role` or **Secret** key here.

---

## Part 2: Vercel (puts the site online)

**Option A: no coding tools needed**
1. Make a free account on **github.com**. Click **+** → **New repository**, name it `two-doors-down`, and create it.
2. On the new repo's page, click **uploading an existing file**. Drag in `index.html`, `app.js`, `config.js`, `README.md` and the `supabase` folder, then click **Commit changes**.
3. Go to **vercel.com** and sign up with your GitHub account. Click **Add New** → **Project**, pick `two-doors-down`, and click **Deploy**. Leave all settings as they are.
4. In under a minute you get a link like `https://two-doors-down.vercel.app`. That's your site.

**Option B: you have Node installed**
```
cd two-doors-down
npx vercel        # log in, accept the defaults
npx vercel --prod # puts it at your public link
```

To change the site later, edit the files and upload them again, or run `npx vercel --prod` again. Vercel updates the live link in about a minute.

---

## Part 3: Try it end to end

1. Open your Vercel link and click **Continue as bar** → **Create account**. Add a couple of menu items with discounts.
2. Open the link in another browser or a private window. Click **Continue as host** → **Create account**, and use your host code.
3. Add a party with your own phone number, then tap **Text guest**. Open the link from the text on your phone. That's the diner experience, with no account needed.
4. Change a discount on the bar side. It updates on the host's **Partner deals** panel and on your phone right away.

---

## How the logins work
- **Bars** sign up with a username and password, plus their name, type of spot, walk time and a color. Each bar can only change its own menu and only sees guests headed to it.
- **Hosts** sign up with a username, a password and the host code. Hosts see the full waitlist and the Tonight page.
- **Diners** never log in. Each party gets a private link, and that link only shows their own spot on the list, never anyone's phone number.
- Passwords are stored by Supabase, scrambled (hashed). Nobody can read them, including you.
- Usernames become logins like `lanternbar@users.twodoorsdown.app` behind the scenes. No email is ever sent.

**Forgot a password?** In Supabase, go to **Authentication** → **Users**, find the user, and delete them. They can then sign up again with the same username. Delete the old bar first in **Table Editor** → `venues` if you want a fresh start.

**Change the host code later:** in the SQL Editor, run
```sql
update settings set host_code = 'NEW-CODE-HERE';
```

---

## Still to add
- **Automatic texts (Twilio).** Today the **Text guest** button opens Messages on the host's phone with the text already written. Fully automatic texts need a Twilio account and a small server function on Vercel.
- **Real payments (Stripe).** Payment is simulated. No card is charged.
- **More than one restaurant.** Right now the site runs one restaurant, the one named in `settings`.
