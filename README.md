<p align="center"><a href="https://sanket-manohar.github.io/12in14/"><img src="brand/12in14-banner.png" alt="12in14: get through Google Play's 12 testers, 14 days rule" width="100%"></a></p>

<p align="center">
  <a href="https://sanket-manohar.github.io/12in14/"><b>Open 12in14</b></a> ·
  <a href="https://sanket-manohar.github.io/12in14/manual.html">User manual</a> ·
  <a href="https://github.com/sanket-manohar/12in14">GitHub</a>
</p>

# 12in14

New personal Google Play developer accounts must run a closed test with **at least 12 testers opted in for 14 days in a row** before they can publish. 12in14 is a free tool that helps you get there.

- **Testers** get one link or QR code with every step, a daily one-tap check-in and a feedback form.
- **You** get a dashboard with your progress to 12, the earliest day you can apply, who to follow up with, and drafts for Google's production questions.
- **Your data stays yours.** Everything is stored in a Google Sheet in your own Google account. There is no server and no sign-up.

## Use it (developers)

1. Open the [setup page](https://sanket-manohar.github.io/12in14/setup.html) and follow the steps to copy the 12in14 Sheet into your Google account (about 3 minutes).
2. In the Sheet, choose a dashboard password and open your dashboard.
3. Add your app, share the join link, and watch your testers' 14 days fill up.

The [user manual](https://sanket-manohar.github.io/12in14/manual.html) explains every screen. It is also available as a [PDF](site/12in14-User-Manual.pdf).

## Host your own copy

1. Fork this repository and set `siteUrl` in `tools/config.json` to your GitHub Pages address.
2. Run `node tools/build.js` and push.
3. In your repository, go to **Settings → Pages** and set **Source** to **GitHub Actions**. The site publishes on every push to `main`.

To offer the one-click "Make my copy" button, create a template Sheet as described in [docs/DEVELOPING.md](docs/DEVELOPING.md).

## Develop

```
node tools/build.js        # rebuild after editing backend/
node tests/core.test.js    # logic tests
node tests/gas.test.js     # Apps Script tests
```

More in [docs/DEVELOPING.md](docs/DEVELOPING.md). Security details are in [docs/SECURITY.md](docs/SECURITY.md).

## Disclaimer

12in14 is not affiliated with or endorsed by Google. Google Play is a trademark of Google LLC. It can't guarantee that Google approves your app, and tester counts depend on what testers report. Read the [Terms, disclaimer and risks](https://sanket-manohar.github.io/12in14/terms.html) and the [Privacy policy](https://sanket-manohar.github.io/12in14/privacy.html) before use.

## License

[MIT](LICENSE) © 2026 Sanket Santosh Vidya Manohar

## Author

**Sanket Santosh Vidya Manohar** · [sanketmanohar.com](https://sanketmanohar.com) · [GitHub](https://github.com/sanket-manohar) · [YouTube](https://youtube.com/@sanketmanoharstudio) · [Instagram](https://www.instagram.com/sanketmanoharstudio/)
