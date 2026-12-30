# errortracker-browser

Send browser JavaScript and React errors to [errortracker](https://errortracker.dev). Tracking is free.
No dependencies and no build step. About 5 KB gzipped, unminified.

## Script tag

```html
<script src="https://errortracker.dev/sdk/browser/errortracker.js"></script>
<script>
  ErrorTracker.init({
    key: 'YOUR_PROJECT_KEY',
    endpoint: 'https://errortracker.dev/api/v1/events',
    release: 'v1.4.0',          // optional: powers Blame the Deploy
    environment: 'production',
  });
</script>
```

## npm

```bash
npm install errortracker-browser
```

```js
import ErrorTracker from 'errortracker-browser';
ErrorTracker.init({ key: 'YOUR_PROJECT_KEY', endpoint: 'https://errortracker.dev/api/v1/events' });
```

## React

```jsx
import { ErrorBoundary, reactErrorHandler } from 'errortracker-browser/react';

<ErrorBoundary fallback={({ reset }) => <button onClick={reset}>Try again</button>}>
  <App />
</ErrorBoundary>

// React 19: also report errors React recovers from by itself
createRoot(el, { onUncaughtError: reactErrorHandler(), onCaughtError: reactErrorHandler() });
```

## What it sends

Uncaught errors and unhandled promise rejections, with the stack, page URL, browser and release.
Use these for everything else:

```js
ErrorTracker.captureException(err);                         // something you caught
ErrorTracker.captureMessage('Payment widget failed', 'warning');
ErrorTracker.setUser(user.id);                               // an id, never an email
ErrorTracker.setTag('plan', 'pro');
```

Options: `sampleRate` (0 to 1), `ignoreErrors` (strings or regexes), `beforeSend(event)` (edit, or return null to drop).

## Safety

- Never breaks your page: everything is wrapped, sending is async, failures are dropped.
- At most 30 events a minute per page; the same error within 5 seconds is sent once.
- Masks secret-looking values (API keys, JWTs, bearer tokens, `?token=` in URLs) before sending. The server masks again.
- Your project key can only send errors, never read them. Limit it to your domains on the Setup page.
- Sends no cookies (`credentials: 'omit'`).

## Source maps

Minified code reports frames like `app.3f9a.js:1:48210`. Upload your maps after each build and
errortracker shows your real files, functions and source lines instead:

```bash
ERRORTRACKER_SECRET=ets_... npx errortracker-upload-sourcemaps \
  --dir dist --url-prefix '~/' --release v1.4.0 \
  --endpoint https://errortracker.dev/api/v1/source-maps --delete-after
```

- `--release` must equal the `release` you pass to `init`.
- `--url-prefix` + the file's path inside `--dir` must be the path the browser loads it from
  (`dist/assets/app.js` with `'~/'` is `/assets/app.js`).
- The **secret** key (from the Setup page) goes in your CI secrets. The public key is refused.
- `--delete-after` removes the `.map` files so you don't deploy your source code.
- On Git Bash (Windows), quote `'~/'` and set `MSYS_NO_PATHCONV=1`, or the shell rewrites the path.

Tests: `node test.js`
