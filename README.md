# Bentley's Books — GitHub Pages edition

This is a static browser port of the supplied Bentley's Books reader/admin. It keeps the original palette, book shelf, year filing, reader toolbar, contents, bookmarks, search, themes, font size, spacing, and view controls. It reads the same published folder structure produced by `booksCore.py`:

```text
books/
  library.json
  books/<bookId>/
    book.json
    ch001.json
    cover.jpg
    images/
    fonts/
```

## Important GitHub Pages limitation

GitHub Pages only serves static files. It cannot run the original Tkinter Python app, write to the repository, or make a book uploaded by one visitor appear for everyone else. The browser edition can display books already committed in `books/`. Admin-side edits and EPUB imports are browser-local until they are exported and committed to the repository. Browser storage is not a shared library and may be cleared by the user.

The Python EPUB conversion engine (`booksCore.py`) has not been silently replaced with a server process. Existing converted Bentley's Books JSON is the authoritative input format. To publish an EPUB imported in the browser, use **Export library files**, unzip the downloaded archive, and merge its `books/` folder into this site's `books/` folder before committing. The browser Admin can import EPUBs locally and export a ZIP containing a compatible `books/` folder. That conversion path preserves the EPUB's original chapter HTML and stylesheets as embedded content; the original Python `booksCore.py` converter remains the reference converter for the original styled-block format.

## Put it on GitHub Pages

1. Download and unzip this folder.
2. Sign in to GitHub and create a new repository, for example `bentleys-books`. Public is simplest for GitHub Pages.
3. Open the repository, choose **Add file → Upload files**, and upload `index.html`, `styles.css`, `app.js`, `README.md`, and the `books` folder. Commit the files to the `main` branch.
4. In the repository, open **Settings → Pages**.
5. Under **Build and deployment**, choose **Deploy from a branch**.
6. Select branch **main** and folder **/(root)**, then click **Save**.
7. Wait for GitHub to publish the site. The Pages URL appears in **Settings → Pages** and usually looks like `https://YOUR-USERNAME.github.io/bentleys-books/`.

## Add books

1. Run your existing Bentley's Books Admin on your computer and import the EPUB there.
2. Copy the contents of its `published` folder into this site's `books/` folder, preserving `library.json`, book IDs, chapter JSON filenames, images, and fonts.
3. Upload/commit the changed `books/` folder to GitHub. Pages will redeploy automatically.

Do not rename book IDs or chapter files: the paths in `library.json` and `book.json` depend on them.

## Notes

- The EPUB importer uses JSZip from jsDelivr, so the first import requires an internet connection.
- The browser app's reading position, settings, bookmarks, and shelf metadata are stored in `localStorage`; imported chapter content is stored in that browser's IndexedDB.
- For a private/personal library, keep the repository private only if your GitHub plan supports private-repository Pages for your account. A public repository means your book files are publicly accessible.
- The browser rendering uses CSS columns rather than Tkinter's exact canvas text-measurement engine. It retains book markup and styles where available, but pagination can differ slightly by browser, device, and installed fonts.
