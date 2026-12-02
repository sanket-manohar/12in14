# Security

## Reporting a problem

If you find a security issue, please don't open a public issue. Contact the author through [sanketmanohar.com](https://sanketmanohar.com) with the details, and allow time for a fix before sharing it.

## How 12in14 protects data

- **Secrets:** admin keys, join codes and tester tokens are 256-bit random values (base64url). Against a quantum attacker, Grover's search still leaves 128 bits.
- **Two factors for the dashboard:** the *connection code* (`TT1.` + base64 of `{u: scriptUrl, k: adminKey}`) **and** a *dashboard password*. The password is chosen in the Sheet's own setup window, which only the Sheet's owner can open. The browser derives a 256-bit key from it with PBKDF2-SHA256 (600,000 rounds), and only that key and the salt are saved, in Script Properties. The password never leaves the browser.
- **Signed requests:** every admin request is `HMAC-SHA256(signKey, "TT-v1\n" + ts + "\n" + nonce + "\n" + deviceId + "\n" + payload)`, where `signKey = HMAC-SHA256(passwordKey, "TT-sign\n" + adminKey)`. The script rejects anything unsigned, older than 10 minutes, or with a nonce it has already seen (CacheService). A leaked code alone, a leaked password alone, or a captured request is useless.
- **In the browser:** the saved connection is AES-256-GCM encrypted under a key derived from the password. "Keep me signed in" stores only a non-extractable signing `CryptoKey` in IndexedDB for 7 days.
- **Two-step sign-in for new devices:** a device the Sheet hasn't approved must also pass a 6-digit check before any admin action runs. By default the code is emailed to the Sheet owner (valid 10 minutes, 5 tries, also shown in the Sheet menu under "Show sign-in code"). The owner can switch to an authenticator app (TOTP, RFC 6238) under "Two-step sign-in". Email stays available as a fallback for a lost phone. Approved devices are kept in the `DEVICES` property. A new admin key or password clears them.
- **Security tab (in the Sheet, edited by the owner):** a master switch (`12in14 is ON`) that makes `doPost`, `doGet` and the daily job refuse everything, and the site shows a "paused" popup; `Block all new devices` (auto-set after 10 wrong codes an hour); per-device `Approved` and `Blocked` flags (a device is auto-blocked after 5 wrong codes); and on/off switches for each owner email. Only necessary emails are on by default.
- **Sign-in log tab:** every success and failure with time, device, time zone, and the IP and location the dashboard reports from GeoJS. Apps Script can't see the real client IP, so these are hints, not proof. Writes are capped at 120 an hour, and the last 2,000 rows are kept.
- **Alerts:** the owner is emailed when a new device signs in, and after repeated wrong passwords (at most once every 6 hours). There's deliberately no lock-out, because the web app address is in every join link and a lock-out would let anyone block the owner.
- **Kill switches:** "Make a new admin key" and "Change dashboard password" in the Sheet's menu both sign out every device.
- **Copies:** keys and passwords are bound to the Sheet ID, so copies of the template never share them.
- **Join code**: random per app, carried in the join link and QR code. Required for sign-up. The developer can rotate it without affecting existing testers.
- **Tester token**: random per tester, carried in their personal link. It gives access only to that tester's own record.
- **Transport:** HTTPS everywhere. Google's servers and current Chrome negotiate post-quantum hybrid key exchange (ML-KEM) for TLS. Data at rest in Google Sheets is encrypted by Google (AES-256).
- All input is length-limited and validated server-side. Links must be `https://`. Values that could start a Sheet formula are escaped. The pages escape everything they render and ship a strict Content-Security-Policy (no inline scripts, `connect-src` limited to Google Apps Script).
- A tester can delete their own data. Asking to resend a personal link answers the same way whether or not the email exists, and it is rate-limited.
