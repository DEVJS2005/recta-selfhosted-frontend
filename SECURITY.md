# Security Policy

## Reporting a Vulnerability

If you think you have identified a security issue with an Encode project, **do not open a public issue**.

To responsibly report a security issue, please navigate to the Security tab for the repo and click "Report a vulnerability."

![Screenshot of repo security tab showing "Report a vulnerability" button](./security_report.png)

## Reporting Guidelines

- Include a detailed description of the vulnerability.
- Provide steps to reproduce the issue.
- Mention any affected versions of the software.
- Include any possible workarounds or mitigations.

## Resolution Process

Upon receiving a vulnerability report, we will:

1. Acknowledge ASAP.
2. Assess the issue and confirm its validity.
3. Provide updates on the status of the resolution.
4. Release a fix or workaround as necessary.

## Confidentiality Notice

Please do not disclose security vulnerabilities publicly until a fix has been made available. We appreciate your cooperation in keeping the details confidential.

Thank You

## Self-hosted session model (known residual risk)

In local (self-hosted) auth mode the backend JWT is kept in `localStorage`
(`recta.auth.token`) so the installed PWA stays signed in. Any script running
on the app origin can read it, which makes XSS equivalent to session theft
until the token expires. Current mitigations:

- strict production CSP without script `'unsafe-inline'`/`'unsafe-eval'`
  (`style-src 'unsafe-inline'` remains for React/Recharts inline styles);
- the service worker never intercepts or caches authenticated/API traffic;
- logout, token expiry and API 401 clear the token, the cached profile
  (`user_data`), the selected household and all Cache Storage entries;
- a root-relative API base is resolved under the app base path, so the
  Bearer token is not sent to other apps sharing the origin root.

Residual risks that need backend/deployment changes, not frontend tweaks:

- Move the session to an `HttpOnly; Secure; SameSite` cookie (with CSRF
  protection), or to a short-lived access token in memory plus a rotating
  refresh token. Until then, keep the backend token TTL short.
- `localStorage` is shared by every path on the origin: another app served
  from the same host (e.g. under a different subpath) can read the token.
  Prefer a dedicated origin/subdomain for Recta where possible.
