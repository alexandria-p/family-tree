# family-tree

A collaborative family tree on an infinite canvas: index cards for people, relationship lines, documents, jobs and photo-to-card text recognition.

**Status:** in use. Family members sign in and share one tree in Supabase: cards, relationships, templates, photos and documents are saved to the database, and everyone sees each other's cursors and edits live. If the shared tree can't be loaded, the site says so; it never falls back to a copy kept in the browser.

For development without a database, run the local demo (example tree, no sign-in, kept in your browser):

```bash
npm install
npm run dev:demo
```

In the demo, try collaboration: open it in two tabs, give each tab a different name/colour (click **You** at top right), then open the same card in both.
