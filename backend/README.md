# Apps Script backend (clasp)

This folder is the staff-facing web app. It keeps the same `/exec` JSON contract the PWA already uses.

After cutover:

- Deploy as **Execute as: Me** (`USER_DEPLOYING`) and **Anyone, even anonymous** (`ANYONE_ANONYMOUS`). The PWA `fetch()` call does not send a Google browser session; staff identity is the Google ID token in the POST body.
- Set Script Properties `GOOGLE_CLIENT_ID`, `DATA_API_URL`, `DATA_API_SECRET`. `SESSION_SECRET` is created on first use if missing.
- Keep the existing Microsoft / SharePoint properties.
- Do not put database passwords in this folder.

Copy `.clasp.json.example` to `.clasp.json` locally. Do not commit a real script id if the repository is public.

```
clasp push
```

Do not deploy from this repository until the owner approves go-live.
