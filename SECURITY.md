# Security Policy

## Reporting a vulnerability

Please do not report security problems in public issues.

Report them privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. The report stays visible only to you and the maintainers until a fix
is published.

Write in Russian or English and include:

- the Abysse version and the system (Windows 10/11 or macOS);
- what an attacker can do, and what they need for it;
- steps to reproduce, or a proof of concept.

Do not include your subscription link, HWID or server addresses unless the problem depends on
them.

You will get an answer as soon as possible. Once the problem is confirmed, it is fixed in a new
release, and the report is published after that release.

## Supported versions

Only the latest release receives security fixes. This covers the application, the bundled
service in `vendor/abysse-service` and the Windows taskbar module in `native/network-icon`.
