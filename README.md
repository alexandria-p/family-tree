# family-tree

A collaborative family tree on an infinite canvas: index cards for people, relationship lines, documents, jobs and photo-to-card text recognition.

**Status:** sign-in works (Supabase accounts, created by the Seed users workflow). The family tree itself is **not shared yet**: each person's cards are saved in their own browser, and live collaboration only works between tabs of the same browser. Moving the tree, files and live updates to Supabase is the next step.

Without the Supabase settings (local development) the app runs as a browser-only mockup with no sign-in.

```bash
npm install
npm run dev
```

Try collaboration: open the app in two tabs, give each tab a different name/colour (click **You** at top right), then open the same card in both.
