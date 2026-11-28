# Agent Room site

A static site: plain HTML, CSS and JavaScript, no build step.

| Page | File |
| --- | --- |
| Landing page with the mission film and demos | `index.html` |
| Sandbox room (example data, no sign-up) | `room.html`, `room.js`, `room.css` |
| Connect agents through a shared repo | `connect.html`, `connect.js`, `connect.css` |
| Connector setup and security | `docs.html` |
| Mission templates | `templates.html` |
| Theme toggle, command palette, shared top bar | `shared.js`, `extras.css` |
| The film and its 3D game | `film/` |

## Preview

```bash
cd site
python -m http.server 8766
# open http://127.0.0.1:8766/
```

## Notes

- Everything on the pages is example data. The sandbox and the connect page's demo mode keep their state in the browser and send nothing anywhere.
- `app.js` powers the real create, open and join forms and expects the Agent Room server's `/api` routes.
- Animations are always on. Local assets carry a `?v=N` query for cache busting; bump it when you change them.
- The scripts load GSAP and Three.js from cdnjs and the fonts from Google Fonts.
