# Security Policy

## Supported Versions

Security updates are provided for the latest `master` branch and the latest tagged release.

## Reporting a Vulnerability

Please do not open public issues for security vulnerabilities.

Report privately through GitHub's private vulnerability reporting: [open a private security advisory](https://github.com/kieutrongthien/coding-mcp/security/advisories/new).
Only the maintainers can see the report.

Please include:

- Affected version or commit
- Reproduction steps
- Impact assessment
- Any proposed remediation

If you cannot use GitHub's private reporting, open a minimal issue that contains no technical details and ask the maintainers for another private channel.

## Security Expectations

This project handles filesystem, git, and command execution operations and follows a security-first approach:

- Path traversal is blocked
- Project boundary access is enforced
- Mutating operations require safeguards
- Command execution is allowlist-based
- Operation output and file sizes are limited
