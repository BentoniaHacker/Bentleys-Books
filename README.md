# Bentley's Books — GitHub Pages

The site has two separate entry pages in the same GitHub Pages deployment:

- Reader: `https://bentoniahacker.github.io/Bentleys-Books/`
- Admin: `https://bentoniahacker.github.io/Bentleys-Books/Admin/`

The reader lives at the repository root (`index.html`). The admin lives in `Admin/index.html`. They share `app.js`, `styles.css`, and the published `books/` data. The admin page always uses Bentley's original Night palette; this does not overwrite the reader's saved theme preference.

## Upload the change to GitHub

1. Download and unzip the updated website package.
2. Open your `Bentleys-Books` repository on GitHub.
3. Choose **Add file → Upload files**.
4. Upload the updated `index.html`, `styles.css`, `app.js`, and `README.md`, plus the entire `Admin` folder. Keep the folder name exactly `Admin` (capital A).
5. Do not delete or rename your existing `books/` folder or its contents. If the package contains a `books/` folder, merge it with the existing one rather than replacing your book collection.
6. Commit the changes to the branch and folder already selected in **Settings → Pages** (usually `main` and `/(root)`). You do not need to create a second Git branch.
7. Wait for the Pages deployment to finish, then visit both URLs above. If the old page is cached, hard-refresh (`Cmd+Shift+R` on Mac or `Ctrl+Shift+R` on Windows).

## File layout

```text
Bentleys-Books/
├── index.html          # Reader page
├── styles.css          # Shared styles; Night is locked on Admin
├── app.js              # Shared reader/admin logic
├── README.md
├── .nojekyll
├── Admin/
│   └── index.html      # Admin page
└── books/
    ├── library.json
    └── books/<book-id>/...
```

## Important GitHub Pages limitation

GitHub Pages serves static files. It cannot run the original Tkinter Python app, write directly to the GitHub repository, or make an import by one visitor appear automatically for every visitor. Admin imports and edits are stored in that browser until exported. Use **Export library files**, unzip the archive, merge its `books/` folder into the repository's `books/` folder, and commit those changes to publish them.

The browser edition retains the published JSON book format and the original Bentley's Books palette and interface wording where represented in the browser port. Browser CSS pagination is not identical to the original Python canvas text-measurement engine, and the browser EPUB importer is not the same implementation as `booksCore.py`; page breaks and some EPUB styling can therefore vary by browser. Existing Python-published books remain the preferred source data.

## Add books using the original Python app

1. Run your existing Bentley's Books Admin on your computer and import the EPUB there.
2. Copy the contents of its `published` folder into this site's `books/` folder, preserving `library.json`, book IDs, chapter JSON filenames, images, and fonts.
3. Commit the changed `books/` folder to GitHub. Pages will redeploy automatically.

The browser EPUB importer loads JSZip from jsDelivr, so EPUB import requires an internet connection.
