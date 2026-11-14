# Security Policy

## Supported Versions

Security updates and defensive hardening are actively maintained for the latest beta release branch (`v0.1.x-beta`).

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |
| < 0.1.0 | :x:                |

## Threat Model & Defensive Scope

**AI Bard: Fantastic Journey** operates directly on desktop environments (Windows/macOS) and supports local area network (LAN) peer-to-peer memory synchronization alongside autonomous LLM/plugin execution. Our ongoing defensive security auditing focuses on:

1. **LAN Multi-Agent Sync Integrity:** Preventing unauthorized node spoofing, replay attacks, and malformed payload injection across LAN discovery and memory synchronization channels.
2. **Indirect Prompt Injection & Action Gating:** Ensuring untrusted inputs from external files, drag-and-drop payloads, or peer agents cannot bypass execution boundaries or trigger unintended local system commands.
3. **Electron IPC & Sandbox Isolation:** Enforcing strict context isolation between renderer processes, preload scripts, and privileged main-process APIs (including `safeStorage` credential handling and subprocess spawning).

## Reporting a Vulnerability

If you discover a security vulnerability or sandbox bypass in this project, please report it responsibly rather than opening a public issue:

- **Contact:** Use GitHub's private vulnerability reporting: [Report a vulnerability](https://github.com/YingWuJUn/Fantastic_Journey/security/advisories/new)
- **Response Timeline:** We aim to acknowledge reports within 48 hours and provide a patched release or mitigation advisory upon verification.
