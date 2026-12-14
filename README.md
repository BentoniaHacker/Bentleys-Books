# Bentley's Books

- Reader:  https://bentoniahacker.github.io/Bentleys-Books/
- Admin:   https://bentoniahacker.github.io/Bentleys-Books/Admin/

## How it fits together

| Folder / file | What it is |
|---|---|
| `index.html`, `style.css`, `reader.js` | The reader (a web port of the Python reader) |
| `Admin/` | The admin page: drop an EPUB, pick a year |
| `published/` | The library every device reads (`library.json` + one folder per book) |
| `inbox/` | Where the Admin page leaves new EPUBs until GitHub converts them |
| `tools/` | The Python converter (`booksCore.py`) that GitHub runs |
| `.github/workflows/publish.yml` | Converts the inbox, saves `published/`, and re-deploys the site |

Drop an EPUB on the Admin page -> it lands in `inbox/` -> the GitHub Action converts it with the same
Python code as the desktop admin -> the site redeploys (about 1-2 minutes) -> every device shows it.

## One-time setup

1. Create a **public** repo named `Bentleys-Books` and put every file from this folder in it
   (including the hidden `.github` folder and `.nojekyll`). GitHub Desktop or git handles that best.
2. Repo **Settings > Pages > Build and deployment > Source: GitHub Actions**.
3. Repo **Settings > Actions > General > Workflow permissions: Read and write permissions** (Save).
4. Create a token for the Admin page: GitHub **Settings > Developer settings > Personal access tokens >
   Fine-grained tokens > Generate new token**. Repository access: only `Bentleys-Books`.
   Permissions: **Contents: Read and write**, and optionally **Actions: Read-only** (build progress).
5. Open `/Admin/`, paste the token once per device/browser, and drop EPUBs.

Reading needs no token and no sign-in. Anything you publish is public to anyone who has the link.
