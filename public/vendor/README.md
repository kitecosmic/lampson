Browser dependencies are stored locally so the UI works without a CDN.

Markdown rendering:

- Marked 18.4.0: `https://cdn.jsdelivr.net/npm/marked@18.4.0/lib/marked.umd.js` (MIT, see marked.LICENSE).
- DOMPurify 3.5.0: `https://cdn.jsdelivr.net/npm/dompurify@3.5.0/dist/purify.min.js` (see dompurify.LICENSE).

When upgrading, replace the pinned build and license together and run the chat Markdown tests.
