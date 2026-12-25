# CoDraw

Draw together in the browser. Each room has a shared canvas, live cursors, freehand strokes, an eraser, shapes, text, zoom, pan and a shared undo history.

## Run locally

Use Node.js 24 and npm. Open a terminal in the directory that contains this README.

```sh
npm ci
npm start
```

Open [CoDraw](http://127.0.0.1:3000). Choose **Share board** and open the copied link in another tab. Drawing in either tab should update the other. Open the root address again to create a new room. Bookmark the URL to return to a saved board.

- Choose **T** and click the board to add text. Press Enter to save or Escape to cancel.
- Use **PNG** to download the visible area without the grid or cursors. Choose **Print** and the browser's **Save as PDF** option to create a PDF. Pan and zoom first to frame the drawing.
- Undo and redo affect the whole room. Clear removes the room's drawing and undo history after confirmation.
- A local link works on the same computer. For remote collaboration, share the address of a deployed instance.

## Update an existing checkout

Keep a copy of your local changes. Use the supplied Git patch or copy the files below from the ZIP. The old and new Socket.IO events differ, so update both sides together. Restart the server and reload every open tab. The previous server held drawings only in memory. Export any old board you need before shutting it down, for example with a screenshot.

| Files | Change |
| --- | --- |
| `package.json`, `package-lock.json` | Replace both for the new start command, tests and dependencies. |
| `server/index.js` | Replace the Socket.IO server. |
| `server/store.js`, `server/access.js`, `server/validate.js` | Add storage, optional login and validation. |
| `public/index.html`, `public/script.js`, `public/style.css` | Replace all three for the new protocol and controls. |
| `test/board.test.js` | Add the integration tests. |
| `.gitignore`, `.env.example` | Include both hidden files. Merge any existing ignore rules and preserve local settings. |

Run `npm ci` again after updating. Keep your existing `.git` directory.

## Storage and access

A local run needs no configuration. The server stores boards in `data/codraw.sqlite`. Keep that file on persistent storage. The server removes empty live rooms from memory and retains saved boards until you clear or remove them. Closing a tab does not delete a drawing.

To configure a different setup, copy `.env.example` to `.env` and set the options you need. Restart after changes. Never commit passwords or database credentials.

| Setting | Effect |
| --- | --- |
| `HOST`, `PORT` | Defaults to `127.0.0.1` and `3000`. Set `HOST=0.0.0.0` when required by a hosting service. |
| `SQLITE_FILE` | Custom path for the local database. |
| `MONGODB_URI` | Use MongoDB instead of SQLite. Include the database name, for example `mongodb://127.0.0.1:27017/codraw`. Changing stores does not migrate boards. |
| `REDIS_URL` | Optional Socket.IO adapter for multiple Node processes using the same MongoDB database. |
| `BOARD_PASSWORD`, `JWT_SECRET` | Set both to enable one shared password across all rooms. Generate a random signing secret with `openssl rand -hex 32`. Use a separate password. |

By default, anyone who can reach a room can edit or clear it. The optional login issues an eight-hour JWT held in the open tab. Refreshing the page requires signing in again. All participants have the same permissions. There are no individual accounts or private room owners.

For a hosted instance, use HTTPS, a persistent disk or MongoDB, and access controls appropriate to the group. For multiple servers, set the same MongoDB URI, Redis URL and login settings on every server. The load balancer should support WebSockets and sticky sessions for Socket.IO polling. The login rate limiter is local to each process.

## How edits work

1. On each connection the client joins once and receives a snapshot with a revision number. Edits pause while offline. An unfinished stroke can be lost on disconnect.
2. Cursor messages are throttled to about 30 per second. Live strokes are temporary previews. The server saves one action when the pointer is released.
3. Each server processes edits in order per room. A database revision check prevents simultaneous servers from silently replacing each other's edits.
4. The server sends each confirmed change to everyone, including the author. Undo removes the last action. Redo sends one restored action. A new edit clears redo.
5. A missed revision triggers a fresh snapshot. The client also checks the revision every 15 seconds.

The database stores a complete snapshot for each edit. This keeps the code simple for small boards, but write cost grows with history. Each room has a limit of 10,000 actions or 4 MiB of serialized history, including redo. Text entries are limited to 500 characters and each stroke can contain up to 10,000 points. Large-scale performance has not been measured.

## Tests

```sh
npm test
```

Five tests run locally. The sixth runs when both test URLs are supplied. Use dedicated disposable services because the test writes a temporary board.

```sh
TEST_MONGODB_URI=mongodb://127.0.0.1:27017/codraw_test \
TEST_REDIS_URL=redis://127.0.0.1:6379 npm test
```

## Author

Krishna Verma · ECE, IIIT Allahabad
