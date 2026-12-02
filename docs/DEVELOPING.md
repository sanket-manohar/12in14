# Developing 12in14

## How it fits together

```
 GitHub Pages (static site)                Developer's Google account
 ┌───────────────────────────┐            ┌─────────────────────────────┐
 │ index / setup / privacy   │            │ Google Sheet                │
 │ dashboard.html  ──────────┼── fetch ──▶│  Apps Script web app        │
 │ join.html (testers) ──────┼── fetch ──▶│   (Code.gs, doPost)         │
 └───────────────────────────┘            │  tabs: apps, testers,       │
                                          │        checkins, feedback   │
                                          │  daily trigger: reminders + │
                                          │        developer update     │
                                          └─────────────────────────────┘
```

- `backend/core.js`: all the business logic (actions, validation, 14-day maths, emails). Pure JS, no storage of its own.
- `backend/sheets.gs`: Apps Script glue (Sheet storage, `doPost`, setup, daily trigger, menu).
- `backend/Code.gs`: **generated** by `node tools/build.js` (core + glue + your site URL). This is the one file developers paste into their Sheet. A copy is served at `site/apps-script/Code.gs` for the setup page.
- `site/`: the static website. `site/js/core.js` is a copy of the core used for **demo mode**, which runs entirely in the browser with example data (`dashboard.html#demo`).

## Creating the master template (once, by the site owner)

Developers set up by clicking **Make my copy** on the setup page, which copies your master Sheet with the script inside. To create it:

1. Set `siteUrl` in `tools/config.json` and run `node tools/build.js`.
2. In your Google account, open a new Sheet (sheets.new) and name it **12in14**.
3. **Extensions → Apps Script.** Rename the project to **12in14** (developers see this name on Google's permission screen). Replace the code with `backend/Code.gs` and save.
4. Select the function `prepareTemplate` and click **Run**, then allow access. This writes the welcome tab and makes sure no keys or triggers get copied.
5. **Share → General access → Anyone with the link → Viewer.**
6. Copy the Sheet's address, change the ending from `/edit…` to `/copy`, and paste it into `tools/config.json` as `templateUrl`, for example `https://docs.google.com/spreadsheets/d/1AbC…/copy`. Run `node tools/build.js` and push.

Never run `setup` in the master template, and don't deploy it. Even if you do, each copy makes its own admin key on first setup, and keys only work in the Sheet that created them. When you change `Code.gs`, update the master template too. Only new copies get the change. Existing users update by hand (see the setup page).

## Commands

```
node tools/build.js          # rebuild Code.gs and site/js/core.js after editing backend/
node tests/core.test.js      # business logic
node tests/gas.test.js       # Code.gs against a fake Apps Script environment
cd site && python3 -m http.server 8765   # then open http://localhost:8765/dashboard.html#demo
node tests/e2e.js /tmp       # browser test of demo mode (needs the server above and Playwright)
node tests/e2e-secure.js     # browser test of real sign-in against a simulated Google backend
```

## Limits

- Google gives outside tools no way to see who opted in to a closed test. Testers report it themselves, and the developer can tick "Confirmed" after checking Play Console.
- A consumer Gmail account can send about 100 script emails a day.
- Each request reads whole Sheet tabs, which is fine for hundreds of testers but not for tens of thousands.

Third-party code: `site/js/vendor/qrcode.js` is qrcode-generator by Kazuhiko Arase, MIT licence.
